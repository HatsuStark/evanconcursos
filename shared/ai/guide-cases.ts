// Casos interativos da apostila: aparecem no meio do texto, logo depois do parágrafo com a regra que aplicam, e o aluno
// escolhe uma opção antes de ver a resposta (escolher antes de ver obriga a lembrar, e isso fixa). Três tipos:
// "na prática" (situação concreta), "parece, mas não é" (a regra geral parece valer, mas cai na exceção) e "questão" (no
// formato da banca). Sem dependências: usado pela apostila, pela tela, pela leitura em voz e pelas fontes do áudio.

export type GuideCaseKind = 'na_pratica' | 'parece_mas_nao' | 'questao';
export interface GuideCase { apos: number; tipo: GuideCaseKind; enunciado: string; opcoes: string[]; correta: number; explicacao: string }

export const CASE_LABEL: Record<GuideCaseKind, string> = { na_pratica: 'Na prática', parece_mas_nao: 'Parece, mas não é', questao: 'Questão estilo banca' };
export const MAX_CASES_PER_SECTION = 5;

const tidy = (t: string) => t.replace(/\[([^\]\n]{2,80}?\bart\.[^\]\n]*)\]/g, '$1').replace(/\.{2,}/g, '.').trim();

// Só ficam casos completos: enunciado, 2 a 5 opções diferentes, resposta entre elas e explicação. `apos` vai para a faixa
// dos parágrafos da seção (fora dela, o caso vai para o fim). `bad`: texto que não pode ir ao aluno (ex.: destaque sem
// marcação).
export function cleanCases(cases: unknown, paragraphs: number, bad: (t: string) => boolean = () => false): GuideCase[] {
  if (!Array.isArray(cases)) return [];
  const out: GuideCase[] = [];
  for (const c of cases as Partial<GuideCase>[]) {
    // Opção sem ponto final (a tela e a voz dizem "Resposta: X."); citação sem o colchete das fontes ("[CF, art. 38]").
    const opcoes = (c.opcoes ?? []).map((o) => tidy(String(o ?? '')).replace(/[\s.]+$/, '')).filter(Boolean);
    const enunciado = tidy(String(c.enunciado ?? '')), explicacao = tidy(String(c.explicacao ?? ''));
    const correta = Number(c.correta);
    const tipo: GuideCaseKind = c.tipo === 'parece_mas_nao' || c.tipo === 'questao' ? c.tipo : 'na_pratica';
    if (!enunciado || !explicacao || opcoes.length < 2 || opcoes.length > 5 || new Set(opcoes.map((o) => o.toLowerCase())).size !== opcoes.length) continue;
    if (!Number.isInteger(correta) || correta < 0 || correta >= opcoes.length || bad(enunciado)) continue;
    const apos = Number(c.apos);
    out.push({ apos: Number.isInteger(apos) && apos >= 1 && apos <= paragraphs ? apos : Math.max(paragraphs, 1), tipo, enunciado, opcoes, correta, explicacao });
    if (out.length >= MAX_CASES_PER_SECTION) break;
  }
  return out.sort((a, b) => a.apos - b.apos);
}

// Em texto corrido, com a resposta: leitura em voz, fontes do áudio e das questões geradas, conferência das citações.
export const caseText = (c: GuideCase) => `${CASE_LABEL[c.tipo]}: ${c.enunciado} Resposta: ${c.opcoes[c.correta] ?? ''}. ${c.explicacao}`;
export const casesText = (cases: GuideCase[] | undefined) => (cases ?? []).map(caseText);
