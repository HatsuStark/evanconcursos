// Casos interativos da apostila: aparecem no meio do texto, logo depois do parágrafo com a regra que aplicam, e o aluno
// escolhe uma opção antes de ver a resposta (escolher antes de ver obriga a lembrar, e isso fixa). Três tipos:
// "na prática" (situação concreta), "parece, mas não é" (a regra geral parece valer, mas cai na exceção) e "questão" (no
// formato da banca). Sem dependências: usado pela apostila, pela tela, pela leitura em voz e pelas fontes do áudio.

export type GuideCaseKind = 'na_pratica' | 'parece_mas_nao' | 'questao';
// `resposta`: a opção correta por extenso, como a IA devolve desde 2026-12-05 (o índice sozinho saía trocado); apostilas
// anteriores não têm.
export interface GuideCase { apos: number; tipo: GuideCaseKind; enunciado: string; opcoes: string[]; correta: number; explicacao: string; resposta?: string }
type RawCase = Partial<GuideCase>;

export const CASE_LABEL: Record<GuideCaseKind, string> = { na_pratica: 'Resolva o caso', parece_mas_nao: 'Parece, mas não é', questao: 'Questão estilo banca' };
export const MAX_CASES_PER_SECTION = 5;

const tidy = (t: string) => t.replace(/\[([^\]\n]{2,80}?\bart\.[^\]\n]*)\]/g, '$1').replace(/\.{2,}/g, '.').trim();

// Números de um texto, em algarismos ("60", "1.997", "2º") ou por extenso ("trinta", "quarenta e cinco"). "um/uma"
// ficam de fora: quase sempre são artigo.
const UNITS: Record<string, number> = { dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10, onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19 };
const TENS: Record<string, number> = { vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90 };
const HUNDREDS: Record<string, number> = { cem: 100, cento: 100, duzentos: 200, trezentos: 300, quatrocentos: 400, quinhentos: 500 };
export function numbersIn(text: string): Set<number> {
  const out = new Set<number>();
  for (const m of text.matchAll(/\d+(?:\.\d{3})*/g)) out.add(Number(m[0].replace(/\./g, '')));
  const words = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z]+/).filter(Boolean);
  const val = (w: string | undefined) => (w ? HUNDREDS[w] ?? TENS[w] ?? UNITS[w] : undefined);
  for (let i = 0; i < words.length; i++) {
    let n = val(words[i]);
    if (n === undefined) continue;
    // "cento e vinte e cinco": depois de centena vem dezena ou unidade; depois de dezena, só unidade.
    for (let v: number | undefined; words[i + 1] === 'e' && (v = val(words[i + 2])) !== undefined && v < (n % 100 === 0 ? 100 : n % 10 === 0 && n % 100 >= 20 ? 10 : 0); i += 2) n += v;
    out.add(n);
  }
  return out;
}

// A explicação contradiz a resposta quando cita o número de uma opção errada e nunca o da correta (ex.: resposta
// "60 dias", explicação "o prazo de trinta dias").
export function contradictsAnswer(c: Pick<GuideCase, 'opcoes' | 'correta' | 'explicacao'>): boolean {
  const right = numbersIn(c.opcoes[c.correta] ?? '');
  if (!right.size) return false;
  const said = numbersIn(c.explicacao);
  if ([...right].some((n) => said.has(n))) return false;
  return c.opcoes.some((o, i) => i !== c.correta && [...numbersIn(o)].some((n) => !right.has(n) && said.has(n)));
}

const key = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// Só ficam casos completos: enunciado, 2 a 5 opções diferentes, resposta entre elas e explicação. `apos` vai para a faixa
// dos parágrafos da seção (fora dela, o caso vai para o fim). `bad`: texto que não pode ir ao aluno (ex.: destaque sem
// marcação).
export function cleanCases(cases: unknown, paragraphs: number, bad: (t: string) => boolean = () => false): GuideCase[] {
  if (!Array.isArray(cases)) return [];
  const out: GuideCase[] = [];
  for (const c of cases as RawCase[]) {
    // Opção sem ponto final (a tela e a voz dizem "Resposta: X."); citação sem o colchete das fontes ("[CF, art. 38]").
    const opcoes = (c.opcoes ?? []).map((o) => tidy(String(o ?? '')).replace(/[\s.]+$/, '')).filter(Boolean);
    const enunciado = tidy(String(c.enunciado ?? '')), explicacao = tidy(String(c.explicacao ?? ''));
    // Com a resposta por extenso, ela decide a posição; resposta que não é nenhuma das opções derruba o caso.
    const byText = c.resposta === undefined ? -2 : opcoes.findIndex((o) => key(o) === key(tidy(String(c.resposta ?? '')).replace(/[\s.]+$/, '')));
    const correta = byText === -2 ? Number(c.correta) : byText;
    const tipo: GuideCaseKind = c.tipo === 'parece_mas_nao' || c.tipo === 'questao' ? c.tipo : 'na_pratica';
    if (!enunciado || !explicacao || opcoes.length < 2 || opcoes.length > 5 || new Set(opcoes.map((o) => o.toLowerCase())).size !== opcoes.length) continue;
    if (!Number.isInteger(correta) || correta < 0 || correta >= opcoes.length || bad(enunciado)) continue;
    if (contradictsAnswer({ opcoes, correta, explicacao })) continue;
    const apos = Number(c.apos);
    out.push({ apos: Number.isInteger(apos) && apos >= 1 && apos <= paragraphs ? apos : Math.max(paragraphs, 1), tipo, enunciado, opcoes, correta, explicacao, resposta: opcoes[correta]! });
    if (out.length >= MAX_CASES_PER_SECTION) break;
  }
  return out.sort((a, b) => a.apos - b.apos);
}

// Em texto corrido, com a resposta: leitura em voz, fontes do áudio e das questões geradas, conferência das citações.
export const caseText = (c: GuideCase) => `${CASE_LABEL[c.tipo]}: ${c.enunciado} Resposta: ${c.opcoes[c.correta] ?? ''}. ${c.explicacao}`;
// Casos gravados antes da conferência (2026-12-05) podem ter a resposta trocada: ficam de fora daqui e da tela.
export const shownCases = (cases: GuideCase[] | undefined) => (cases ?? []).filter((c) => !contradictsAnswer(c));
export const casesText = (cases: GuideCase[] | undefined) => shownCases(cases).map(caseText);
