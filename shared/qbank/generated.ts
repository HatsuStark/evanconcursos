// Questões inéditas da IA para a sessão: o plano B quando o banco de questões não tem mais questão no tema (a triagem de
// relevância descarta as de outro tema). Seguem o formato e o estilo da banca, cobram só o tema da sessão e se apoiam
// nos artigos oficiais da lei seca. Ficam no mesmo cache das questões reais (qid "ia-…"), então correção, caderno de
// erros, explicação e comentários funcionam igual, e são reaproveitadas entre estudantes com o mesmo tema.
import { z } from 'zod';
import { MARK_RULE, marksToHtml, missingMark } from '../ai/marks.ts';
import { casesText, type GuideCase } from '../ai/guide-cases.ts';
import { unverifiedPrecedents, type Court, type PrecedentKind } from '../legal/juris.ts';
import { normalizeText } from '../ai/notice.ts';
import { roleContext } from '../ai/plan.ts';
import { bancaStyle, combineTarget, styleBlock, styleKind, type BancaStyle } from './banca-style.ts';

// qgen-v2: média a difícil de verdade. A v1 saía genérica ("assinale a correta" sobre o tema inteiro, só caput, distratores
// absurdos como "a arbitragem é vedada"). Agora o prompt traz questões reais da banca no tema como modelo de estilo e nível,
// pede caso concreto, parágrafos, incisos e exceções, e distrator que troca um único detalhe do texto da lei.
// Questões de versões anteriores não são reaproveitadas.
// qgen-v3: receita de dificuldade por tipo de tema (lei, prática, língua, cálculo), apostila da sessão como fonte e
// alternativas embaralhadas no código.
// qgen-v4: a IA decide primeiro o que a questão cobra e a troca de cada distrator (o fundamento vem antes do enunciado na
// resposta), confere se só uma alternativa se sustenta, escreve enunciado que não cita "a apostila" nem "o trecho" (o
// candidato não os vê), limita comando negativo a uma questão por lote e mistura itens certos e errados em certo ou errado.
// No nível superior, as súmulas e teses oficiais do tema (as mesmas da apostila) entram como fonte: até 2 questões do lote
// podem cobrá-las, e questão que cita súmula ou tema fora dos fornecidos é descartada (citesUnknownPrecedent).
// qgen-v5: variedade. Num tema curto (LEF, arts. 1º e 2º) quase todas as questões cobravam o mesmo parágrafo, com o mesmo
// caso de moldura e a mesma resposta certa. A lista de "já criadas" levava só o começo do enunciado (a moldura), sem o
// ponto cobrado; agora leva o comando e a resposta certa (coveredLine). O prompt manda dar um ponto diferente das fontes
// a cada questão e variar a situação, e o código descarta a questão cuja resposta certa repete a de outra (sameAnswer).
// qgen-v6: molde da banca (banca-style.ts, medido nas questões reais de FGV, VUNESP, FCC e CEBRASPE): formato do
// enunciado, comando e forma das alternativas de cada uma. Em tema de lei com dois ou mais trechos, parte do lote junta
// dois dispositivos, na forma da banca, e a questão diz quais usou ("dispositivos", gravado em ia_dispositivos para medir).
// O estilo entra na chave do tema: questão no molde da FGV não serve a quem faz CEBRASPE.
// qgen-v7: molde da banca também fora de lei (Português, Matemática e Raciocínio, Informática). Em Português no molde
// da VUNESP, FCC e CEBRASPE, o lote traz um texto original ("texto") e todas as questões são sobre ele; a questão que
// cita trecho que não está no texto sai (quotesInText).
// qgen-v8: em Português no molde da VUNESP, FCC e CEBRASPE, cada questão traz o próprio trecho curto (2 a 5 frases) no
// enunciado, no lugar do texto-base compartilhado da v7; a alternativa que cita passagem fora do trecho derruba a questão.
export const GENERATED_PROMPT_VERSION = 'qgen-v8';
export const GENERATED_BANCA = 'Inédita (IA)';
export const GENERATED_MAX = 5;

// Proporção na sessão: enquanto o banco ainda tem questão no tema, a IA entra no máximo 1 para cada 3 reais, também no
// começo da sessão (antes, sem questão real respondida, ou num pedido que não achou questão nova por demora ou triagem, a
// IA completava tudo, e os estudantes reclamavam do excesso). Só com o banco esgotado no tema (apiDry: nenhum assunto
// vivo ou busca vazia sem estourar o tempo) a IA completa o que faltar. Sem nada para mostrar (empty), 1 da IA, para o
// estudante não ficar parado.
export const API_PER_GENERATED = 3;
export function generatedRoom(o: { missing: number; sessionQids: string[]; apiDry: boolean; empty?: boolean }) {
  if (o.missing <= 0) return 0;
  if (o.apiDry) return o.missing;
  const ai = o.sessionQids.filter((q) => q.startsWith('ia-')).length, api = o.sessionQids.length - ai;
  const ratio = Math.max(0, Math.min(o.missing, Math.floor(api / API_PER_GENERATED) - ai));
  return o.empty ? Math.max(1, ratio) : ratio;
}

export const GeneratedQuestions = z.object({
  questoes: z.array(z.object({
    // Primeiro campo de propósito: a IA planeja a regra e as trocas antes de escrever o enunciado e as alternativas.
    fundamento: z.string().describe('Escreva antes do enunciado. O que decide a resposta (dispositivo de lei, regra, procedimento ou a conta) e o detalhe que os distratores trocam, em até 40 palavras.'),
    dispositivos: z.array(z.string()).describe('Rótulos, como nos colchetes das fontes, dos dispositivos de lei que a resposta exige (ex.: "CPC, art. 238"); vazio se não há trecho de lei.'),
    enunciado: z.string().describe('Trecho chamado de "destacado" no comando vai entre **duplo asterisco**.'),
    alternativas: z.array(z.string()).describe('5 alternativas sem a letra; vazio em certo ou errado.'),
    gabarito: z.string().describe('Letra correta (A a E) ou C/E em certo ou errado.'),
  })),
});
export const generatedJsonSchema = () => z.toJSONSchema(GeneratedQuestions, { target: 'draft-7' });

export interface GenSource { ref: string; text: string }
// Súmula ou tese oficial do STF/STJ fornecida como fonte: ref é o rótulo citável ("Súmula 17/STJ").
export interface GenJuris extends GenSource { court: Court; kind: PrecedentKind; number: number }
export const GENERATED_JURIS_MAX = 6;
// A questão cita súmula ou tema que não está entre os fornecidos (sem jurisprudência fornecida, qualquer citação).
export const citesUnknownPrecedent = (q: { enunciado: string; alternativas: string[]; fundamento?: string }, juris: GenJuris[] = []) =>
  unverifiedPrecedents([q.enunciado, ...q.alternativas, q.fundamento ?? ''].join('\n'), juris).length > 0;
// O que a questão cobra, para comparar e para a lista de "já criadas": em múltipla escolha, o texto da alternativa certa;
// em certo ou errado, o próprio item.
export function answerText(enunciado: string, alternativas: string[], gabarito: string) {
  const i = gabarito.trim().slice(0, 1).toUpperCase().charCodeAt(0) - 65;
  return plain(alternativas.length > 2 && alternativas[i] ? alternativas[i]! : enunciado);
}
// Linha da lista de "já criadas": o fim do enunciado (o comando, não a moldura do caso) e a resposta certa.
export function coveredLine(enunciado: string, alternativas: string[], gabarito: string) {
  const e = plain(enunciado), a = answerText(enunciado, alternativas, gabarito);
  return alternativas.length > 2 ? `${e.length > 180 ? '…' : ''}${e.slice(-180)} → ${a.slice(0, 220)}` : e.slice(0, 320);
}
// Duas questões com a mesma resposta certa (ou o mesmo item), ainda que com outras palavras: palavras em comum sobre o
// total de palavras das duas. Resposta curta ("30 dias", um número) não entra: coincide sem ser repetição.
export const SAME_ANSWER_RATIO = 0.6;
const words = (s: string) => new Set(normalizeText(s).split(' ').filter((w) => w.length > 2));
export function sameAnswer(a: string, b: string) {
  const x = words(a), y = words(b);
  if (Math.min(x.size, y.size) < 6) return false;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= SAME_ANSWER_RATIO;
}
// Tira do lote a questão que repete a resposta de uma já criada ou de outra do mesmo lote.
export function dropRepeated<T extends { enunciado: string; alternativas: string[]; gabarito: string }>(qs: T[], made: string[]): T[] {
  const keys = [...made];
  return qs.filter((q) => {
    const k = answerText(q.enunciado, q.alternativas, q.gabarito);
    if (keys.some((m) => sameAnswer(k, m))) return false;
    keys.push(k);
    return true;
  });
}
// Questão real da banca no tema, usada só como modelo de estilo e dificuldade.
export interface GenExample { enunciado: string; alternativas: string[]; gabarito: string; banca: string }
const plain = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
export const GENERATED_EXAMPLES = 3;
// Chave do tema: a mesma sessão (matéria + título) reaproveita as questões já criadas, de qualquer estudante.
// `cargo`: em conhecimentos específicos e em tema sobre o cargo, a questão depende das atribuições dele (Agente Escolar ×
// Agente de Segurança Escolar no mesmo tema "O espaço escolar"), então o cargo entra na chave.
// Chaves do mesmo tema em todos os moldes (a de cada banca e a geral): para a geração nova não repetir o que outra versão
// ou outra banca já cobrou no tema (caso real: a mesma questão de embargos ao sequestro saiu na v5 e de novo na v7).
const STYLE_SUFFIX = / estilo (fgv|vunesp|fcc|cebraspe)$/;
export const themeFamily = (theme: string) => {
  const base = theme.replace(STYLE_SUFFIX, '');
  return [base, ...(['fgv', 'vunesp', 'fcc', 'cebraspe'] as const).map((s) => `${base} estilo ${s}`)];
};
// `style`: o molde da banca (banca-style.ts); 'geral' fica fora da chave.
export const generatedTheme = (materia: string, title: string, cargo = '', style: BancaStyle = 'geral') =>
  normalizeText(`${materia} | ${title}${cargo ? ` | ${cargo}` : ''}${style !== 'geral' ? ` | estilo ${style}` : ''}`);

// Tipo do tema, que muda o que é "difícil": em lei, o detalhe do dispositivo; em tema prático (limpeza, EPIs, primeiros
// socorros, rotina escolar), a conduta certa entre condutas quase certas; em língua, a regra aplicada a um trecho; em
// cálculo, o resultado certo entre os resultados de erros típicos. A v2 aplicava a receita de lei a tudo e forçava
// "incisos" e "caput" em temas sem lei.
export type ThemeKind = 'lei' | 'pratica' | 'lingua' | 'calculo';
export function themeKind(p: { subject: string; title: string; law: GenSource[] }): ThemeKind {
  const s = normalizeText(`${p.subject} ${p.title}`);
  // Tema jurídico sem trecho de lei na base (lei municipal, estatuto local) continua sendo de lei.
  if (p.law.length || /\b(direito|lei|leis|legislacao|estatuto|codigo|constituicao|regimento|decreto|normas? da corregedoria)\b/.test(s)) return 'lei';
  if (/\b(matematica|raciocinio|estatistica|financeira|calculo|contabilidade|porcentagem|juros|fracoes|equac)/.test(s)) return 'calculo';
  if (/\b(portugues|lingua|gramatica|redacao|interpretacao de texto|ingles|espanhol|ortografia|concordancia|crase)/.test(s)) return 'lingua';
  return 'pratica';
}

const RECIPES: Record<ThemeKind, string> = {
  lei: `- Pelo menos metade das questões é um caso concreto (personagens, fatos e um pedido ao candidato) que exige aplicar a regra, não só reconhecê-la; quando o molde da banca, mais abaixo, der outra proporção, vale o molde.
- Cobre parágrafos, incisos, exceções, ressalvas ("salvo", "exceto", "independentemente de") e a combinação de dois dispositivos do tema; evite questão que se resolve só com o caput mais conhecido.
- Cada distrator é quase verdadeiro: parte do texto da lei e troca um único detalhe (prazo, sujeito, exceção, consequência, "pode" × "deve", absoluta × relativa, de ofício × a requerimento). O erro tem de exigir atenção para ser visto.
- Proibido distrator absurdo ou que contradiz o princípio mais básico do tema (ex.: "a arbitragem é vedada"), e proibido marcar o erro com "jamais", "sempre", "vedado" quando só essas palavras tornam a alternativa falsa. "Privativamente" ou "exclusivamente" só como a troca de um detalhe que a lei define (competência privativa × comum, legitimado exclusivo × concorrente).
- Comando específico, como na prova (ex.: "Nessa situação, de acordo com o CPC, …", "Assinale a alternativa que indica corretamente o juízo competente").`,
  pratica: `- Pelo menos metade das questões é uma situação do dia a dia do cargo (o que aconteceu, onde, com quem) que pede a conduta, o procedimento, o material ou a ordem certa.
- Cobre o porquê e a ordem dos passos, as exceções e os cuidados que o iniciante esquece; evite pergunta de definição que se resolve pelo bom senso.
- Cada distrator é uma conduta plausível que um servidor desatento faria: certa em outra situação, na ordem errada, incompleta ou com um detalhe trocado. Nada de conduta absurda, grosseira ou antiética que ninguém escolheria.
- Não invente números, normas ou siglas: use os da apostila ou regras que você tem certeza de que são práticas reconhecidas.`,
  lingua: `- Cada questão traz um trecho curto e original (2 a 4 frases, escrito por você) e pede a análise de uma palavra, construção ou parte dele.
- Cobre a regra aplicada (classe da palavra no contexto, concordância, regência, crase, pontuação, sentido) e as exceções que a banca explora.
- Cada distrator é um erro típico de quem decorou a regra pela metade: a análise que vale noutro contexto, a regra geral onde cabe a exceção, a classe de palavra parecida.
- A correta precisa ser a única defensável pela gramática normativa; evite ambiguidade de estilo ou de gosto.`,
  calculo: `- Cada questão é um problema com números, de preferência numa situação concreta, que exige pelo menos dois passos de cálculo.
- Faça a conta duas vezes antes de fixar o gabarito; use números que dão resultado exato.
- Cada distrator é o resultado de um erro típico: esquecer uma conversão de unidade, inverter a razão, somar em vez de multiplicar, parar no passo intermediário, arredondar cedo.
- No fundamento, escreva a conta que leva à resposta.`,
};

// Texto da apostila da sessão que serve de base às questões: seções, quadros, o que memorizar e as pegadinhas.
export function guideDigest(g: unknown, max = 6000): string {
  const c = (g ?? {}) as { secoes?: { titulo?: string; texto?: string; exemplos?: string[]; casos?: GuideCase[] }[]; quadros?: { titulo?: string; colunas?: string[]; linhas?: string[][] }[]; memorizar?: string[]; pegadinhas?: string[] };
  const parts = [
    ...(c.secoes ?? []).map((x) => `${x.titulo ?? ''}: ${x.texto ?? ''}${x.exemplos?.length ? ` Exemplos: ${x.exemplos.join(' | ')}` : ''}${x.casos?.length ? ` Casos: ${casesText(x.casos).join(' | ')}` : ''}`),
    ...(c.quadros ?? []).map((q) => `${q.titulo ?? ''}: ${[q.colunas ?? [], ...(q.linhas ?? [])].map((l) => l.join(' / ')).join('; ')}`),
    c.memorizar?.length ? `Memorizar: ${c.memorizar.join('; ')}` : '',
    c.pegadinhas?.length ? `Pegadinhas: ${c.pegadinhas.join('; ')}` : '',
  ].filter(Boolean);
  return parts.map(plain).join('\n').slice(0, max);
}

// duties/otherRoles: atribuições do cargo no edital e os outros cargos dele. Sem elas, a IA deduzia pelo nome e, no edital
// de Suzano, pôs o Agente Escolar na recepção e no controle de acesso, que são do Agente de Segurança Escolar.
// guide: texto da apostila da sessão (guideDigest), a base do conteúdo quando há; a questão não a contradiz.
export function generatedPrompt(p: { banca: string; cargo: string; subject: string; title: string; keyword: string; law: GenSource[]; format: string; n: number; avoid: string[]; examples?: GenExample[]; duties?: string; otherRoles?: string[]; guide?: string; juris?: GenJuris[] }) {
  const ce = /certo/i.test(p.format);
  const juris = (p.juris ?? []).slice(0, GENERATED_JURIS_MAX);
  const kind = themeKind(p);
  const style = bancaStyle(p.banca);
  const combine = combineTarget(p.n, p.law.length, kind === 'lei');
  const examples = (p.examples ?? []).slice(0, GENERATED_EXAMPLES);
  return `Você é professor especialista em concursos e elabora questões inéditas no estilo da banca ${p.banca || 'do concurso'}${p.cargo ? `, para o cargo ${p.cargo}` : ''}.
${roleContext(p.cargo, p.duties, p.otherRoles)}
Disciplina: ${p.subject}
Tema da sessão (cobre SOMENTE este tema): ${p.title}
Palavra-chave: ${p.keyword || '—'}
${p.law.length ? `Trechos oficiais da lei (única fonte legal permitida):\n${p.law.map((l) => `[${l.ref}] ${l.text}`).join('\n\n')}` : 'Nenhum trecho de lei foi fornecido: cobre só regras e conceitos que você tem certeza de que estão em vigor, sem citar número de artigo.'}
${juris.length ? `Jurisprudência oficial do STF e do STJ sobre esses artigos (texto publicado pelo tribunal; única jurisprudência permitida):\n${juris.map((j) => `[${j.ref}] ${j.text}`).join('\n\n')}` : ''}
${p.guide?.trim() ? `Apostila que o estudante leu nesta sessão (base do conteúdo; nenhuma questão pode contradizê-la, e o que não estiver nela só entra se você tiver certeza):\n${p.guide.trim()}` : ''}
${examples.length ? `Questões reais de prova neste tema (modelo de estilo e de dificuldade; não copie o conteúdo):\n${examples.map((e, i) => `Exemplo ${i + 1} (${e.banca || 'banca'}):\n${plain(e.enunciado).slice(0, 900)}${e.alternativas.length ? `\n${e.alternativas.map((a, j) => `${String.fromCharCode(65 + j)}) ${plain(a).slice(0, 300)}`).join('\n')}` : ''}\nGabarito: ${e.gabarito}`).join('\n\n')}` : ''}
${p.avoid.length ? `Questões já criadas para este tema (comando → resposta certa). Estes pontos já foram cobrados: nenhuma questão nova pode ter a mesma resposta certa, nem com outras palavras, nem repetir a situação do caso:\n${p.avoid.map((e) => `- ${e.slice(0, 420)}`).join('\n')}` : ''}
Regras:
- Crie ${p.n} questões ${ce ? 'de certo ou errado (alternativas vazias; gabarito "C" ou "E")' : 'de múltipla escolha com 5 alternativas (gabarito A a E)'}, de dificuldade média a difícil: quem só leu o tema por cima erra.
- Cada questão cobra o tema da sessão: nada de outros assuntos da matéria, mesmo parecidos.
- ${MARK_RULE}
- Caso concreto com servidor do cargo${p.cargo ? ` (${p.cargo})` : ''}: só situações e tarefas que as atribuições dele incluem. Nunca o ponha fazendo o trabalho de outro cargo do edital (ex.: quem cuida da limpeza e conservação não faz controle de acesso nem vigilância).
- Fundamente nas fontes fornecidas: não invente prazos, números ou regras.
- ${juris.length ? 'Jurisprudência: até 2 questões do lote podem cobrar um dos itens fornecidos, citado pelo nome do colchete (ex.: "Súmula 17/STJ"), como a banca faz ("de acordo com o entendimento sumulado do STJ"). Reproduza o sentido do enunciado oficial sem acrescentar regra, exceção ou número, e nessas questões o distrator troca um detalhe do próprio enunciado. As demais questões cobram a lei. Não cite outras súmulas, teses, julgados nem doutrina.' : 'Não cite jurisprudência, súmulas ou doutrina.'}
- Exatamente uma alternativa correta${ce ? '' : '; as alternativas não se referem umas às outras ("todas as anteriores", "A e B") e podem ser lidas em qualquer ordem'}.
- ${ce ? 'Misture itens certos e errados no lote. O item errado parte de uma afirmação verdadeira e troca um único detalhe.' : 'Antes de fixar o gabarito, confira cada distrator contra as fontes: se algum também puder ser defendido como correto, reescreva-o. Questão com duas respostas defensáveis é anulada na prova.'}
- Enunciado autossuficiente: o candidato não vê a apostila nem os trechos de lei que você recebeu. Nunca escreva "segundo a apostila", "conforme o trecho" ou "de acordo com o texto fornecido"; cite a lei pelo nome, como a banca faz.${ce ? '' : '\n- Comando negativo ("INCORRETA", "EXCETO") em no máximo uma questão do lote, com a palavra em maiúsculas.'}
Como chegar à dificuldade média a difícil:
${RECIPES[kind]}
${styleBlock(style, ce, combine, styleKind(kind, p.subject, p.title))}
- Alternativas de tamanho parecido; a correta não pode ser a mais longa nem a mais detalhada.
- Variedade: antes de escrever, liste os pontos cobráveis das fontes (cada parágrafo, inciso, prazo, exceção, conceito, legitimado, consequência) e dê a cada questão do lote um ponto diferente, ainda não cobrado pelas questões já criadas. Duas questões nunca têm a mesma resposta certa. Se os pontos mais conhecidos já foram cobrados, vá aos menos óbvios em vez de repeti-los.
- Varie também a forma: personagens, fatos, começo do enunciado e comando diferentes entre as questões e diferentes das já criadas. Os fatos do caso concreto têm de importar para a resposta; caso que é só moldura (some e a questão continua igual) vira pergunta direta.
- Sem markdown e sem letras antes das alternativas.`;
}

// A IA tende a pôr a correta nas mesmas letras e a deixá-la mais longa e detalhada que as outras, o que entrega a
// resposta. As alternativas são embaralhadas no código, com as letras corretas espalhadas pelo lote, e sai a questão em
// que a correta é bem mais longa que as outras (40% acima da média e 15 caracteres acima da maior).
export const LONG_CORRECT_RATIO = 1.4;
const crossRef = /\b(todas|nenhuma) (as|das) (anteriores|alternativas|acima)|\balternativas? [a-e]\b|\b[a-e] e [a-e]\b/i;
// Alternativas que continuam o comando com ponto e vírgula (molde da FGV): depois de embaralhar, só a última fecha com ponto.
export function fixListPunctuation(alts: string[]) {
  if (alts.filter((t) => /;\s*$/.test(t)).length < alts.length - 1) return alts;
  return alts.map((t, i) => t.replace(/[;.]\s*$/, '') + (i === alts.length - 1 ? '.' : ';'));
}
type GenQ = z.infer<typeof GeneratedQuestions>['questoes'][number];
// Valor de uma alternativa só numérica: "R$ 1.020,00.", "8 horas.", "4/9;", "0,125;", "23%". NaN se não for.
export function numValue(t: string) {
  const s = t.replace(/^R\$\s*/, '').replace(/[;.]\s*$/, '').replace(/\s*(%|horas?|dias?|metros?|m²|anos?|meses|minutos?|reais|pessoas|unidades)$/i, '').trim();
  const frac = s.match(/^(-?\d+)\s*\/\s*(\d+)$/);
  if (frac) return Number(frac[1]) / Number(frac[2]);
  return /^-?[\d.]*\d(,\d+)?$/.test(s) ? Number(s.replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')) : NaN;
}
export const numericAlts = (alts: string[]) => alts.length >= 4 && alts.every((t) => Number.isFinite(numValue(t)));

// Enunciado da IA em HTML: parágrafos por linha em branco, quebra de linha como <br> e tabela em texto ("| A | B |") como
// <table>; a tela não preserva quebras, e a planilha de Informática virava uma linha só.
export function aiHtml(text: string) {
  return text.split(/\n\s*\n/).map((block) => {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 2 && lines.every((l) => l.startsWith('|'))) {
      const rows = lines.filter((l) => !/^\|[\s:|-]+\|?$/.test(l)).map((l) => l.replace(/^\||\|$/g, '').split('|').map((c) => marksToHtml(c.trim())));
      return `<table>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`;
    }
    return `<p>${lines.map(marksToHtml).join('<br>')}</p>`;
  }).join('');
}

export function arrangeBatch(qs: GenQ[], rand: () => number = Math.random): GenQ[] {
  const letters = ['A', 'B', 'C', 'D', 'E'];
  for (let i = letters.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [letters[i], letters[j]] = [letters[j]!, letters[i]!]; }
  let slot = 0;
  return qs.flatMap((q) => {
    const alts = q.alternativas.map((a) => a.replace(/^\s*[A-Ea-e]\s*[).:-]\s*/, '').trim());
    const right = q.gabarito.trim().slice(0, 1).toUpperCase().charCodeAt(0) - 65;
    if (alts.length !== 5 || right < 0 || right > 4) return [q]; // certo ou errado, ou fora do formato (toPublic decide)
    const others = alts.filter((_, i) => i !== right);
    const avg = others.reduce((a, t) => a + t.length, 0) / others.length;
    if (alts[right]!.length > LONG_CORRECT_RATIO * avg && alts[right]!.length - Math.max(...others.map((t) => t.length)) > 15) return [];
    if (alts.some((t) => crossRef.test(t))) return [{ ...q, alternativas: alts }];
    const letter = letters[slot++ % 5]!;
    const rest = others.map((t) => ({ t, k: rand() })).sort((a, b) => a.k - b.k).map((x) => x.t);
    rest.splice(letter.charCodeAt(0) - 65, 0, alts[right]!);
    const placed = rest.map((t, i) => ({ t, right: i === letter.charCodeAt(0) - 65 }));
    // Resultado numérico (6; 12; R$ 420,00.; 4/9): as bancas põem em ordem crescente, e a letra certa segue a ordem.
    const ordered = numericAlts(alts) ? [...placed].sort((x, y) => numValue(x.t) - numValue(y.t)) : placed;
    return [{ ...q, alternativas: fixListPunctuation(ordered.map((x) => x.t)), gabarito: String.fromCharCode(65 + ordered.findIndex((x) => x.right)) }];
  });
}

// Questão no formato público das questões reais, mais a marca do tema para reaproveitar.
export function toPublic(q: Omit<GenQ, 'dispositivos'> & { dispositivos?: string[] }, p: { qid: string; format: string; materia: string; assunto: string; theme: string; year: number; sources?: number; juris?: number; style?: BancaStyle }) {
  const ce = /certo/i.test(p.format) || !q.alternativas.length;
  const alternativas = ce ? [{ letra: 'C', texto: 'Certo', imagens: [] as string[] }, { letra: 'E', texto: 'Errado', imagens: [] as string[] }]
    : q.alternativas.slice(0, 5).map((t, i) => ({ letra: String.fromCharCode(65 + i), texto: marksToHtml(t.replace(/^\s*[A-Ea-e]\s*[).:-]\s*/, '')), imagens: [] as string[] }));
  const gabarito = q.gabarito.trim().slice(0, 1).toUpperCase();
  const valid = ce ? ['C', 'E'].includes(gabarito) : alternativas.some((a) => a.letra === gabarito) && alternativas.length >= 4;
  // Comando que fala em termo destacado sem marcar nenhum: a questão não tem como ser respondida.
  if (!valid || q.enunciado.trim().length < 20 || missingMark(q.enunciado)) return null;
  return {
    payload: {
      // O formato das questões do banco é HTML: texto escapado, e o trecho marcado em negrito.
      qid: p.qid, enunciado: aiHtml(q.enunciado.trim()), tipo: ce ? 'certo e errado' : 'multipla escolha', dificuldade: '4', alternativas,
      textos: [] as string[], anexos: [] as string[], prova: { banca: GENERATED_BANCA, ano: p.year, orgao: '', cargo: '' },
      materia: p.materia, assunto: p.assunto, ia_tema: p.theme, ia_versao: GENERATED_PROMPT_VERSION,
      // Quantos artigos oficiais a IA recebeu: tema que cita artigos só reaproveita questões feitas com o texto da lei.
      ia_fontes: p.sources ?? 0,
      // Quantas súmulas e teses a IA recebeu: questão feita com jurisprudência só é reaproveitada por quem também a recebe.
      ia_juris: p.juris ?? 0,
      // Molde da banca e dispositivos que a IA diz ter usado: mede quantas questões combinam mais de um.
      ia_estilo: p.style ?? 'geral', ia_dispositivos: (q.dispositivos ?? []).slice(0, 6),
    },
    gabarito,
  };
}
