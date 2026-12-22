// Apostila da sessão gerada pela IA: schema, prompt versionado e verificação das citações legais.
// Fontes permitidas: o conteúdo do edital da sessão e os artigos oficiais fornecidos (lei seca).
import { z } from 'zod';
import { MARK_RULE, missingMark } from './marks.ts';
import { casesText, cleanCases } from './guide-cases.ts';
import { isViewTitle, roleContext } from './plan.ts';
import { type Court, type PrecedentKind, unverifiedPrecedents } from '../legal/juris.ts';
import { findLawRefs, inRanges, type LawRef } from '../legal/refs.ts';
import { lawByKey, type LawEntry } from '../legal/registry.ts';

// v5 (e review-v2, deep-v2): linguagem de professor explicando em aula, com todo termo técnico traduzido.
// Casos interativos no meio das seções (2026-12-02) não mudaram a versão, que entra na chave do cache: mudar refaria
// todas as apostilas já lidas. As novas saem com casos; o consumo registra "+casos" (CASES_TAG).
export const GUIDE_PROMPT_VERSION = 'guide-v5';
export const CASES_TAG = '+casos';
// Linguagem sem bordões e sem definir o básico (2026-12-14): também sem mudar a versão, pelo mesmo motivo.
export const TONE_TAG = '+tom2';
// Revisão curta com versão própria: folha de memorização (mapa mental, mnemônicos, gatilhos), sem texto corrido nem
// questões. Mudar só a revisão não refaz as apostilas completas.
// review-v3: a revisão é feita em cartões, um por vez. Gatilhos e perguntas viram perguntas diretas, com resposta que
// começa pela conclusão; a pista solta ("vítima quer desistir da representação") era vaga sem o resto da folha.
// review-v4 (2026-12-11): o mapa mental vira a ficha de uma página (conceito-chave, 4 blocos com ícone, síntese em
// fórmula, como cai, distinção, exemplo, pegadinha, passo mental e para fixar). O `esquema` sai dos 4 blocos, para os
// cartões, o "monte o esquema", o Acervo e o áudio continuarem iguais.
export const REVIEW_PROMPT_VERSION = 'review-v4';
// Aprofundamento: para quem já estudou o tema; mesmo formato da completa, sem repetir o básico.
export const DEEP_PROMPT_VERSION = 'deep-v2';
export const guideVersion = (depth: GuideDepth) => (depth === 'revisao' ? REVIEW_PROMPT_VERSION : depth === 'aprofundamento' ? DEEP_PROMPT_VERSION : GUIDE_PROMPT_VERSION);
export type GuideDepth = 'completa' | 'revisao' | 'aprofundamento';

// Apostila como um professor especialista em concursos monta: objetivos, mapa do tema, seções com prioridade, quadros
// comparativos, o que memorizar, lei seca comentada, pegadinhas, resumo e questões de fixação no formato da banca.
export const Guide = z.object({
  titulo: z.string(),
  introducao: z.string().describe('Contexto e por que o tema importa para a prova, em até 4 frases.'),
  objetivos: z.array(z.string()).describe('O que o aluno saberá fazer ao final, em 3 a 5 itens curtos ("Diferenciar…", "Identificar…").'),
  esquema: z.array(z.object({ topico: z.string(), itens: z.array(z.string()) })).describe('Mapa do tema (mapa mental): 3 a 6 ramos, cada um com 2 a 5 palavras-chave.'),
  secoes: z.array(z.object({
    titulo: z.string(),
    prioridade: z.enum(['alta', 'media', 'baixa']).describe('Quanto o assunto da seção cai em prova deste cargo e banca.'),
    texto: z.string().describe('Explicação didática em parágrafos separados por linha em branco.'),
    exemplos: z.array(z.string()).describe('Exemplos práticos curtos.'),
    casos: z.array(z.object({
      apos: z.number().int().describe('Número do parágrafo do texto (1, 2…) depois do qual o caso aparece: logo depois do parágrafo com a regra que ele aplica.'),
      tipo: z.enum(['na_pratica', 'parece_mas_nao', 'questao']),
      enunciado: z.string().describe('na_pratica e parece_mas_nao: situação concreta com personagem e uma pergunta direta ("Ana pode…?"); questao: enunciado no formato da banca.'),
      opcoes: z.array(z.string()).describe('2 a 5 opções curtas, sem letra no início (ex.: ["Pode", "Não pode"]; certo ou errado: ["Certo", "Errado"]).'),
      // Explicação antes da resposta: o modelo raciocina e só então escolhe (com o índice primeiro, a explicação dizia
      // "trinta dias" e a opção marcada era "60 dias").
      explicacao: z.string().describe('Por que, em 1 ou 2 frases, terminando pela regra aplicada. Escrita antes de escolher a resposta.'),
      resposta: z.string().describe('A opção correta copiada exatamente, a que a explicação acabou de justificar.'),
      correta: z.number().int().describe('Posição da opção correta (a mesma de "resposta"), começando em 0.'),
    })).describe('Casos para o aluno resolver no meio do texto, escolhendo uma opção.'),
    como_banca_cobra: z.string().describe('Como a banca cobra o assunto desta seção, pelo que se vê nas questões fornecidas, em até 2 frases. Vazio se nenhuma questão fornecida tratar dele.'),
  })),
  quadros: z.array(z.object({
    titulo: z.string(), colunas: z.array(z.string()).describe('2 a 4 colunas; a primeira é o critério de comparação.'),
    linhas: z.array(z.array(z.string())).describe('Cada linha com uma célula por coluna, em poucas palavras.'),
  })).describe('Quadros comparativos entre institutos, espécies ou prazos parecidos, que a banca costuma confundir.'),
  legislacao: z.array(z.object({ ref: z.string().describe('Exatamente como no colchete do trecho fornecido, ex.: "CP, art. 312".'), comentario: z.string() })),
  memorizar: z.array(z.string()).describe('Prazos, números, quóruns e listas que precisam ser decorados, tirados dos trechos de lei ou do edital.'),
  mnemonicos: z.array(z.object({
    alvo: z.string().describe('O que o mnemônico ajuda a lembrar (lista, requisitos, ordem, prazos).'),
    mnemonico: z.string().describe('Sigla, palavra ou frase curta fácil de lembrar.'),
    explicacao: z.string().describe('Como decifrar: cada letra ou palavra e o item que representa.'),
  })).describe('Mnemônicos para as listas e sequências do tema. Vazio se nada pede mnemônico.'),
  gatilhos: z.array(z.object({
    pista: z.string().describe('Pergunta direta e completa sobre uma situação que aparece no enunciado, que se entende sozinha (ex.: "A vítima pode desistir da representação depois de oferecida a denúncia?").'),
    resposta: z.string().describe('Começa pela conclusão (Sim, Não, o nome do instituto ou o número) e depois a regra em poucas palavras, com o artigo.'),
  })).describe('Gatilhos de prova em forma de pergunta e resposta curta.'),
  pontos_banca: z.array(z.string()).describe('O que a banca mais cobra neste tema.'),
  pegadinhas: z.array(z.string()),
  resumo: z.array(z.string()).describe('Revisão em tópicos curtos.'),
  questoes: z.array(z.object({
    enunciado: z.string().describe('Trecho chamado de "destacado" no comando vai entre **duplo asterisco**.'),
    alternativas: z.array(z.string()).describe('Alternativas sem a letra; vazio em questão de certo ou errado.'),
    gabarito: z.string().describe('Letra da alternativa correta (A, B…) ou C/E em certo ou errado.'),
    comentario: z.string().describe('Por que o gabarito está certo e o erro das outras, em até 3 frases.'),
  })).describe('Questões de fixação inéditas, no formato e no estilo da banca.'),
  perguntas: z.array(z.object({ pergunta: z.string(), resposta: z.string() })),
  depende_legislacao: z.boolean().describe('true se o conteúdo depende de lei que pode ser alterada.'),
});
export type Guide = z.infer<typeof Guide>;

// ---------- ficha da revisão curta (review-v4) ----------
// Ícones que a IA pode escolher; a tela troca cada nome por um desenho (sem imagem gerada).
export const FICHA_ICONS = ['lei', 'martelo', 'balanca', 'escudo', 'documento', 'carimbo', 'prazo', 'dinheiro', 'pessoa', 'pessoas', 'acordo', 'crianca',
  'predio', 'casa', 'mapa', 'alerta', 'proibido', 'certo', 'lupa', 'chave', 'cadeado', 'livro', 'lampada', 'alvo', 'engrenagem', 'fluxo', 'troca',
  'grafico', 'calculadora', 'computador', 'mensagem', 'carta', 'mundo', 'acessibilidade', 'sirene', 'corrente', 'cerebro', 'quebra_cabeca', 'carro'] as const;
const Icone = z.enum(FICHA_ICONS);
export const Ficha = z.object({
  subtitulo: z.string().describe('Complemento do título em até 7 palavras (ex.: "Ordem, identificação e comunicação").'),
  conceito_chave: z.string().describe('A ideia central do tema em 1 ou 2 frases, com os artigos.'),
  icone: Icone.describe('Ícone do centro da ficha: o que melhor representa o tema.'),
  blocos: z.array(z.object({
    titulo: z.string().describe('Nome curto do bloco, até 3 palavras (ex.: "Fundamento e limites").'),
    icone: Icone,
    itens: z.array(z.string()).describe('2 a 4 frases curtas (até 18 palavras cada), com a regra e o artigo; 1 ou 2 termos-chave por frase entre **duplo asterisco**.'),
  })).describe('Exatamente 4 blocos, na lógica do tema.'),
  sintese: z.string().describe('Fórmula de uma linha com + e →, em maiúsculas (ex.: "FUNDAMENTO + MANDADO + CAUTELAS → CAPTURA").'),
  como_cai: z.object({
    afirmacao: z.string().describe('Afirmação no estilo da banca, para julgar.'),
    explicacao: z.string().describe('Por que, em 1 frase, com o artigo. Escrita antes do gabarito.'),
    gabarito: z.enum(['Certo', 'Errado']),
  }),
  distincao: z.object({ termos: z.string().describe('O que a banca confunde, no formato "A × B".'), explicacao: z.string().describe('A diferença em até 2 frases.') }),
  exemplo: z.object({ situacao: z.string().describe('Situação concreta em 1 frase.'), solucao: z.string().describe('A solução em 1 frase, com a regra.') }),
  pegadinha: z.object({ frase: z.string().describe('Afirmação ERRADA típica da banca, entre aspas.'), explicacao: z.string().describe('Por que está errada, em 1 frase, com o artigo.') }),
  passo_mental: z.array(z.string()).describe('3 a 5 passos curtos para resolver a questão (ex.: ["Localize a pista", "Confira o alcance", "Elimine acréscimos"]).'),
  para_fixar: z.array(z.string()).describe('3 perguntas curtas de autoteste (ex.: "Qual lei cria Município?").'),
});
export type Ficha = z.infer<typeof Ficha>;
export type ReviewGuide = Guide & { ficha?: Ficha };
// O mapa mental (esquema) da revisão sai dos 4 blocos da ficha, sem o destaque.
const unmark = (t: string) => t.replace(/\*\*/g, '');
export const fichaEsquema = (f: Ficha) => f.blocos.map((b) => ({ topico: unmark(b.titulo), itens: b.itens.map(unmark) }));
export const fichaText = (f: Ficha | undefined) => (f ? [f.subtitulo, f.conceito_chave, ...f.blocos.flatMap((b) => [b.titulo, ...b.itens]), f.sintese, f.como_cai.afirmacao, f.como_cai.explicacao,
  f.distincao.termos, f.distincao.explicacao, f.exemplo.situacao, f.exemplo.solucao, f.pegadinha.frase, f.pegadinha.explicacao, ...f.passo_mental, ...f.para_fixar].map(unmark) : []);

export const guideJsonSchema = () => z.toJSONSchema(Guide, { target: 'draft-7' });

// Completa e aprofundamento saem em duas chamadas em paralelo, cada uma com metade da escrita: o texto (começa na hora e
// aparece na tela assim que fica pronto) e a prática (questões, revisão e "como a banca cobra"), que começa quando as
// questões da banca chegam. As duas partem das mesmas fontes (edital e lei), então a prática cobra o que o texto ensina.
// O tempo é quase todo de escrita: numa chamada só, ~4.500 tokens de saída, 45 a 85 s (guide-v4, 2026-11-04).
const Secao = Guide.shape.secoes.element;
export const GuideText = Guide.pick({ titulo: true, introducao: true, objetivos: true, esquema: true, quadros: true, legislacao: true })
  .extend({ secoes: z.array(Secao.omit({ como_banca_cobra: true })) });
export type GuideText = z.infer<typeof GuideText>;
export const GuidePractice = Guide.pick({ memorizar: true, pontos_banca: true, pegadinhas: true, resumo: true, questoes: true, perguntas: true, depende_legislacao: true })
  .extend({ cobranca: z.array(z.object({ assunto: z.string().describe('Assunto do tema, em poucas palavras (ex.: "citação por hora certa").'), como: z.string() }))
    .describe('Como a banca cobra cada assunto do tema, pelo que se vê nas questões fornecidas, em até 2 frases por assunto. Só assuntos que alguma questão trata; vazio sem questões.') });
export type GuidePractice = z.infer<typeof GuidePractice>;
export const guideTextJsonSchema = () => z.toJSONSchema(GuideText, { target: 'draft-7' });

// ---------- escrita em partes (completa e aprofundamento) ----------
// O tempo é quase todo de escrita (~150 tokens/s): o texto inteiro numa chamada levava 30 s ou mais antes de aparecer.
// Primeiro um roteiro curto (título, introdução, objetivos, mapa e a lista de seções com o que cada uma cobre), que aparece
// na hora; depois, em paralelo, a 1ª seção sozinha (para o aluno começar logo), as demais em dois grupos e os quadros com
// a lei comentada. O roteiro vai em todas as chamadas, para as seções não repetirem nem deixarem buraco.
export const GuideOutline = Guide.pick({ titulo: true, introducao: true, objetivos: true, esquema: true }).extend({
  secoes: z.array(z.object({
    titulo: z.string(),
    prioridade: Secao.shape.prioridade,
    cobre: z.string().describe('O que a seção explica, em 1 frase: os pontos e os artigos dela.'),
    termos: z.array(z.string()).describe('Termos técnicos novos, próprios deste tema, que esta seção explica: 0 a 4. Cada termo numa seção só, a primeira que o usa. Sem vocabulário básico do concurso nem termos de temas já estudados.'),
  })).describe('3 a 6 seções, na ordem didática.'),
});
export type GuideOutline = z.infer<typeof GuideOutline>;
export const GuideSections = z.object({ secoes: z.array(Secao.pick({ titulo: true, texto: true, casos: true })).describe('Só as seções pedidas, na ordem pedida.') });
export type GuideSections = z.infer<typeof GuideSections>;
export const GuideExtras = GuideText.pick({ quadros: true, legislacao: true });
export type GuideExtras = z.infer<typeof GuideExtras>;
export const guideOutlineJsonSchema = () => z.toJSONSchema(GuideOutline, { target: 'draft-7' });
export const guideSectionsJsonSchema = () => z.toJSONSchema(GuideSections, { target: 'draft-7' });
export const guideExtrasJsonSchema = () => z.toJSONSchema(GuideExtras, { target: 'draft-7' });

// A 1ª seção sozinha; as demais em até dois grupos, para nenhum ficar muito maior que o outro.
export function sectionGroups(n: number): number[][] {
  if (n <= 0) return [];
  const rest = Array.from({ length: n - 1 }, (_, i) => i + 1), half = Math.ceil(rest.length / 2);
  return [[0], rest.slice(0, half), rest.slice(half)].filter((g) => g.length);
}

const outlineText = (o: GuideOutline) => o.secoes.map((x, i) => `${i + 1}. ${x.titulo} (prioridade ${x.prioridade}): ${x.cobre}${x.termos?.length ? ` [explica: ${x.termos.join(', ')}]` : ''}`).join('\n');
export function guideStage(step: { kind: 'roteiro' } | { kind: 'secoes'; outline: GuideOutline; indices: number[] } | { kind: 'extras'; outline: GuideOutline }): string {
  if (step.kind === 'roteiro') return 'Nesta etapa, faça só o roteiro da apostila: título, introdução, objetivos, mapa mental e a lista de seções, cada uma com título, prioridade, o que ela cobre em 1 frase (com os artigos dela, se houver) e os termos novos que ela explica. Não escreva o texto das seções: ele vem nas etapas seguintes, a partir deste roteiro.';
  const roteiro = `Roteiro já definido da apostila "${step.outline.titulo}":\n${outlineText(step.outline)}`;
  if (step.kind === 'extras') return `${roteiro}\nNesta etapa, faça só os quadros comparativos e a lei seca comentada desse tema. As seções são escritas em separado e já explicam os termos: não os defina de novo.`;
  const wanted = step.indices.map((i) => `${i + 1}. ${step.outline.secoes[i]!.titulo}`).join('; ');
  return `${roteiro}\nNesta etapa, escreva só ${step.indices.length === 1 ? 'a seção' : 'as seções'} ${wanted}, com o título exatamente como no roteiro: texto e casos, cobrindo o que o roteiro diz. Tamanho de seção de apostila: 2 a 4 parágrafos curtos; seção de prioridade baixa, 1 ou 2 parágrafos. As outras seções são escritas em separado: não escreva o conteúdo delas nem o repita. Explique só os termos que o roteiro marca em "explica" ${step.indices.length === 1 ? 'nesta seção' : 'nestas seções'}; os demais são conhecidos ou explicados em outra seção: use-os direto.${step.indices[0] === 0 ? ' Esta é a primeira seção: comece pela regra central do tema, sem apresentar o vocabulário básico.' : ''}`;
}

// Junta o roteiro com o que já foi escrito: seção sem texto ainda é pendente.
export function textFromOutline(o: GuideOutline): GuideText {
  return { titulo: o.titulo, introducao: o.introducao, objetivos: o.objetivos, esquema: o.esquema, quadros: [], legislacao: [],
    secoes: o.secoes.map((x) => ({ titulo: x.titulo, prioridade: x.prioridade, texto: '', exemplos: [], casos: [] })) };
}

// Revisão curta em duas metades paralelas, cada uma com a metade dos campos.
// A ficha é a parte mais longa: o "o que memorizar" foi para a 2ª metade, para as duas terminarem perto.
export const REVIEW_HALVES = [
  { fields: ['titulo', 'introducao', 'ficha', 'mnemonicos', 'gatilhos'], label: 'título, introdução, ficha do tema, mnemônicos e gatilhos de prova' },
  { fields: ['memorizar', 'quadros', 'legislacao', 'pontos_banca', 'pegadinhas', 'resumo', 'perguntas'], label: 'o que memorizar, quadro, lei seca comentada, o que mais cai, pegadinhas, resumo e perguntas de recordação' },
] as const;
// Cada metade tem o próprio schema, só com os seus campos: pedir "deixe vazios os outros" não bastava (a IA escrevia a
// revisão inteira nas duas e não ganhava tempo).
export const ReviewHalves = [
  Guide.pick({ titulo: true, introducao: true, mnemonicos: true, gatilhos: true }).extend({ ficha: Ficha }),
  Guide.pick({ memorizar: true, quadros: true, legislacao: true, pontos_banca: true, pegadinhas: true, resumo: true, perguntas: true, depende_legislacao: true }),
] as const;
export const reviewHalfJsonSchema = (half: 0 | 1) => z.toJSONSchema(ReviewHalves[half], { target: 'draft-7' });
export const reviewStage = (half: 0 | 1) => `Nesta etapa, preencha só: ${REVIEW_HALVES[half].label}. O resto da revisão é feito em separado.`;
// Junta as duas metades: cada campo vem da metade responsável por ele. O esquema sai da ficha.
export function mergeReviewHalves(a: Partial<ReviewGuide>, b: Partial<ReviewGuide>): ReviewGuide {
  const pick = (g: Partial<ReviewGuide>, half: 0 | 1) => Object.fromEntries(REVIEW_HALVES[half].fields.map((f) => [f, g[f as keyof ReviewGuide]]));
  const g = { titulo: '', introducao: '', objetivos: [], esquema: [], secoes: [], quadros: [], legislacao: [], memorizar: [], mnemonicos: [], gatilhos: [], pontos_banca: [], pegadinhas: [],
    resumo: [], questoes: [], perguntas: [], depende_legislacao: !!(a.depende_legislacao || b.depende_legislacao), ...pick(a, 0), ...pick(b, 1) } as ReviewGuide;
  if (!g.ficha) delete g.ficha;
  return g.ficha ? { ...g, esquema: fichaEsquema(g.ficha) } : g;
}
export const guidePracticeJsonSchema = () => z.toJSONSchema(GuidePractice, { target: 'draft-7' });

// Prática ainda chegando: os campos dela vazios, e `parcial` avisa a tela para continuar esperando. `pendentes`: seções do
// roteiro ainda sendo escritas (a tela mostra o título com "escrevendo").
export function partialGuide(t: GuideText, pendentes: number[] = []): Guide & { parcial: true; pendentes?: number[] } {
  return { ...t, secoes: t.secoes.map((x) => ({ ...x, como_banca_cobra: '' })), memorizar: [], mnemonicos: [], gatilhos: [], pontos_banca: [], pegadinhas: [], resumo: [],
    questoes: [], perguntas: [], depende_legislacao: false, parcial: true, ...(pendentes.length ? { pendentes } : {}) };
}
// Cada "como a banca cobra" vai para a seção que mais compartilha palavras com o assunto (título pesa em dobro); sem
// palavra em comum, fica de fora. Uma seção recebe no máximo um.
const words = (t: string) => new Set(t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4));
export function mergeGuide(t: GuideText, p: GuidePractice): Guide {
  const { cobranca, ...rest } = p;
  const como: string[] = t.secoes.map(() => '');
  for (const c of cobranca) {
    const w = words(c.assunto);
    const score = t.secoes.map((x, i) => (como[i] ? -1 : 2 * [...words(x.titulo)].filter((y) => w.has(y)).length + [...words(x.texto)].filter((y) => w.has(y)).length));
    const best = score.indexOf(Math.max(...score));
    if (best >= 0 && score[best]! > 0) como[best] = c.como.trim();
  }
  // Questão que fala em termo destacado sem marcar nenhum não tem como ser respondida: sai.
  return { ...t, ...rest, questoes: rest.questoes.filter((q) => !missingMark(q.enunciado)), mnemonicos: [], gatilhos: [], secoes: t.secoes.map((x, i) => ({ ...x, como_banca_cobra: como[i]! })) };
}

export interface GuideSource { ref: string; text: string }
// Jurisprudência oficial fornecida à apostila (nível superior): ref é o rótulo citável ("Súmula 17/STJ").
export interface GuideJuris extends GuideSource { court: Court; kind: PrecedentKind; number: number }
export const MAX_GUIDE_JURIS = 6;
// Trechos de obras de licença aberta (matérias sem lei): referência de conteúdo; ref = "Guia do Writer 7.1, p. 45".
export const MAX_GUIDE_FONTES = 3;

// ---------- perfil da banca: questões reais que embasam "como a banca cobra" ----------
export const BOARD_SAMPLE_MAX = 8;
const BOARD_TEXT_MAX = 500, BOARD_OPTION_MAX = 140;
export interface BoardQuestion { assunto: string; ano?: number | null; enunciado: string; alternativas: string[] }

// Amostra variada: uma questão de cada assunto por vez, para o perfil não sair de um assunto só.
export function boardSample(questions: BoardQuestion[], max = BOARD_SAMPLE_MAX) {
  const groups = new Map<string, BoardQuestion[]>();
  for (const q of questions) groups.set(q.assunto, [...(groups.get(q.assunto) ?? []), q]);
  const out: BoardQuestion[] = [];
  for (let round = 0; out.length < Math.min(max, questions.length); round++) {
    for (const list of groups.values()) if (list[round] && out.length < max) out.push(list[round]!);
  }
  return out;
}

// Sem questão real não há perfil: a IA não pode descrever a banca de memória. O número de questões fica na apostila.
export function applyBoardEvidence(g: Guide, banca: string, questions: number) {
  const secoes = questions ? g.secoes : g.secoes.map((s) => ({ ...s, como_banca_cobra: '' }));
  return { ...g, secoes, perfil_banca: questions ? { banca, questoes: questions } : null };
}

// Revisão curta (review-v1): folha de memorização para quem já estudou o tema. Mapa mental, mnemônicos, gatilhos de
// prova, o que memorizar, pegadinhas, resumo e perguntas de recordação; sem seções de texto e sem questões de fixação (a
// revisão de teoria usa as questões reais da aba Questões). O prompt pede estes tetos e `trimReview` os garante.
// Medido em 2026-11-03: as revisões guide-v4 tinham 74% do tamanho da completa, quase metade em seções e questões.
export const REVIEW_LIMITS = {
  objetivos: 0, esquema: 6, ramoItens: 4, secoes: 0, paragrafos: 2, textoChars: 700, exemplos: 1, quadros: 1, legislacao: 3, comentarioChars: 220,
  memorizar: 8, mnemonicos: 3, gatilhos: 6, pontos_banca: 4, pegadinhas: 4, resumo: 8, questoes: 0, perguntas: 3, respostaChars: 250,
} as const;
// Corta no fim da última frase que cabe; sem frase que caiba pela metade, corta na palavra com reticências.
export function clipText(t: string, max: number) {
  if (t.length <= max) return t;
  const s = t.slice(0, max), end = Math.max(s.lastIndexOf('. '), s.lastIndexOf('.\n'), s.endsWith('.') ? s.length - 1 : -1);
  return end >= max / 2 ? s.slice(0, end + 1) : s.slice(0, s.lastIndexOf(' ') > 0 ? s.lastIndexOf(' ') : max).trimEnd() + '…';
}
// A tela e a voz já mostram "pista → resposta": tira o "se a questão falar em" que a IA às vezes repete na pista.
export const cuePista = (t: string) => {
  const s = t.replace(/^\s*se\s+(a\s+questão|o\s+enunciado|a\s+assertiva)\s+(falar|mencionar|disser|trouxer|citar)\s+(em\s+|que\s+)?/i, '').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : t;
};
export const FICHA_LIMITS = { blocos: 4, itens: 4, passos: 5, perguntas: 3 } as const;
export function trimReview<G extends Partial<ReviewGuide>>(g: G): G {
  const L = REVIEW_LIMITS, cut = <T,>(list: T[] | undefined, n: number) => list?.slice(0, n), F = FICHA_LIMITS;
  return {
    ...g,
    ...(g.ficha ? { ficha: { ...g.ficha, blocos: g.ficha.blocos.slice(0, F.blocos).map((b) => ({ ...b, itens: b.itens.slice(0, F.itens) })),
      passo_mental: g.ficha.passo_mental.slice(0, F.passos), para_fixar: g.ficha.para_fixar.slice(0, F.perguntas) } } : {}),
    objetivos: cut(g.objetivos, L.objetivos), esquema: cut(g.esquema, L.esquema)?.map((e) => ({ ...e, itens: e.itens.slice(0, L.ramoItens) })),
    secoes: cut(g.secoes, L.secoes)?.map((s) => ({
      ...s, texto: clipText(s.texto.split(/\n\s*\n/).slice(0, L.paragrafos).join('\n\n'), L.textoChars), exemplos: cut(s.exemplos, L.exemplos) ?? [],
    })),
    quadros: cut(g.quadros, L.quadros), legislacao: cut(g.legislacao, L.legislacao)?.map((l) => ({ ...l, comentario: clipText(l.comentario, L.comentarioChars) })),
    memorizar: cut(g.memorizar, L.memorizar), mnemonicos: cut(g.mnemonicos, L.mnemonicos), gatilhos: cut(g.gatilhos, L.gatilhos)?.map((x) => ({ ...x, pista: cuePista(x.pista) })), pontos_banca: cut(g.pontos_banca, L.pontos_banca), pegadinhas: cut(g.pegadinhas, L.pegadinhas),
    resumo: cut(g.resumo, L.resumo), questoes: cut(g.questoes, L.questoes),
    perguntas: cut(g.perguntas, L.perguntas)?.map((p) => ({ ...p, resposta: clipText(p.resposta, L.respostaChars) })),
  };
}

const FULL_TEXT = `- Ordem didática: do conceito e da regra geral para as exceções e os detalhes; cada seção explica, põe o aluno para aplicar a regra (casos) e destaca o que a prova costuma perguntar. Priorize o que mais cai: seção de prioridade alta ganha mais texto, a de baixa só o essencial.
- secoes: 3 a 6 seções; quadros: 1 ou 2.
- objetivos e esquema: curtos; o esquema é o mapa mental do tema, na ordem das seções.`;
// Visão geral (sessão que junta temas pouco cobrados, no prazo curto): uma seção curta por tema, só o essencial. Não muda a
// versão do prompt; o título "Visão geral: …" já entra na chave do cache.
const VIEW_TEXT = `- Visão geral: a sessão junta temas pouco cobrados pela banca, para o aluno ver o essencial de cada um sem gastar o tempo dos mais cobrados.
- secoes: uma por tema do título (2 a 4), cada uma curta: a regra geral, o que mais cai e a pegadinha mais comum. Prioridade média ou baixa. Sem detalhes raros.
- quadros: 0 ou 1. objetivos e esquema: curtos, um ramo por tema.`;
// As questões e perguntas do fim ficaram poucas: a prática principal está nos casos, no meio do texto.
const FULL_PRACTICE = `- questoes: 2, cobrando o ponto mais importante do tema que junte duas seções; perguntas: 3.`;
const DEEP_TEXT = `- Aprofundamento: o aluno já estudou o tema e resolveu questões. Não repita definições nem a regra geral: no máximo uma frase de lembrete por seção.
- secoes: 3 a 5, sobre o que separa quem acerta de quem erra: exceções e ressalvas, distinções finas entre institutos parecidos, prazos e sujeitos que a banca troca, casos práticos em que a regra geral não se aplica, combinação de artigos. Os casos de cada seção são difíceis, no nível das questões mais difíceis da banca.
- quadros: 1 ou 2, comparando o que a banca costuma confundir.
- objetivos e esquema: curtos.`;
const DEEP_PRACTICE = `- Aprofundamento: o aluno já estudou o tema e resolveu questões. pegadinhas: 5 a 8, cada uma com a troca exata que a banca faz.
- questoes: 2, de dificuldade difícil, cada uma combinando duas exceções ou distinções do tema; distratores que trocam um único detalhe do texto da lei.
- perguntas: 3, de recordação ativa sobre as exceções e distinções.`;
// Casos no meio do texto (guide-cases.ts): o aluno escolhe antes de ver a resposta.
const CASE_RULES = (ce: boolean, banca: string) => `- casos: o aluno resolve no meio da leitura, tocando numa opção, logo depois da regra. Seção de prioridade alta: 3 ou 4 casos; média: 2 ou 3; baixa: 1 ou 2. Cada caso fica depois do parágrafo com a regra que aplica (apos = número desse parágrafo), espalhados pela seção, nunca todos no fim.
  - na_pratica: situação concreta com personagem, órgão e fatos ("Ana, servidora estável, foi demitida por portaria, sem processo. A demissão vale?"), opções curtas ("Vale" / "Não vale", ou 3 a 4 saídas possíveis). Aplica a regra; não basta reconhecer a definição.
  - parece_mas_nao: situação em que a regra geral parece valer, mas cai na exceção ou no detalhe que a banca usa como pegadinha. Pelo menos um em cada seção de prioridade alta ou média que tenha exceção.
  - questao: no formato da ${banca || 'banca'}: ${ce ? 'afirmação de certo ou errado (opções ["Certo", "Errado"])' : 'múltipla escolha com 4 ou 5 alternativas'}, inédita. Pelo menos uma em cada seção de prioridade alta ou média.
  - O enunciado traz todos os fatos de que a resposta depende. Se a regra tem condição ("bens imóveis que assegurem o pagamento", "desde que…", "salvo se…"), o enunciado diz se ela está cumprida ("tem um imóvel de valor suficiente para cobrir custas e honorários"); nunca deixe a resposta depender de um fato que o aluno precisa supor.
  - Escreva a explicação primeiro e só então a resposta: a resposta é a opção que a explicação justifica, com os mesmos números, prazos e sujeitos. Confira número por número antes de fechar o caso.
  - Uma única opção correta, sem ambiguidade; as erradas são confusões reais de quem estuda o tema. Opções curtas e de tamanho parecido: a correta nunca é a mais longa nem a única com justificativa (a justificativa vai na explicação). Varie a posição da correta. Pergunta de sim ou não ("pode…?", "vale…?", "as duas valem…?"): opções só "Sim" / "Não" (ou "Pode" / "Não pode", "Vale" / "Não vale"), sem complemento, e o sim ou não responde exatamente à pergunta feita (pergunta "podem valer ao mesmo tempo?" com resposta "convivem" é "Sim"). A explicação diz por que e termina pela regra. Casos diferentes entre si e diferentes dos exemplos do texto.`;
// Tom de professor explicando em aula, para quem está se preparando para o concurso: acessível, mas sem tratar o aluno
// como leigo. Antes a regra era traduzir todo termo técnico para quem "nunca estudou", com frases-modelo entre aspas: a IA
// definia "mandado" a esta altura do estudo e copiava os modelos (média de 8 "na prática" e 7 "ou seja" por apostila, em
// 61 apostilas até 2026-12-14). Por isso as regras abaixo não trazem frases prontas, só um
// parágrafo inteiro como modelo de tom: sem ele, cortar os bordões deixou o texto com cara de doutrina.
const voiceRules = (deep: boolean) => `Linguagem (obrigatório):
- Escreva como um bom professor de cursinho em aula: fale com o aluno ("você"), em tom próximo e direto, sem gíria. ${deep ? 'O aluno já estudou este tema.' : 'O aluno já estuda para este concurso: o tema é novo para ele, o mundo do concurso não.'}
- Acessível não é definir palavra conhecida: é explicar a regra como você a contaria em voz alta. Diga quem faz o quê, quando e o que acontece se não fizer, e por que a regra existe quando isso ajuda a lembrar. Não copie a redação da lei nem escreva como livro de doutrina ("restando assegurada", "ostenta", "diploma impugnado", "dilação pericial"); do texto da lei, use literalmente só as palavras que a banca cobra.
- Modelo de tom (siga o jeito, nunca o conteúdo nem as frases): "A citação por hora certa resolve um problema comum: o réu que se esconde. O oficial foi duas vezes, não achou ninguém e desconfia de que ele está fugindo. Então avisa alguém da família ou um vizinho de que volta no dia útil seguinte, na hora marcada. Se o réu sumir de novo, a citação vale do mesmo jeito. Conte as idas antes de marcar a alternativa: são duas, não três."
- Vocabulário básico do concurso e do cargo (ex.: processo, juiz, autos, mandado, despacho, citação, intimação, réu, servidor, recurso, prazo, requerimento, deferir, requisição), expressão que se explica sozinha (ex.: reforço policial) e os termos dos temas que o aluno já estudou: use direto, sem definir e sem contar uma história para apresentá-los. A exceção é quando o próprio termo é o assunto do tema: aí ensine o conceito com a precisão que a prova cobra.
- Termo técnico novo, próprio deste tema: explique uma única vez, em poucas palavras, dentro da frase em que aparece, e depois use-o normalmente. Nunca defina o mesmo termo de novo.
- Ritmo: comece cada seção direto no que importa (a regra, a dúvida que ela resolve ou o erro que derruba candidatos), sem aquecimento. Cada frase traz informação nova: não diga a regra e em seguida a mesma regra com outras palavras, nem feche o parágrafo repetindo o que acabou de dizer.
- Ao comentar um artigo, vá direto ao que ele determina, com palavras simples, e ao detalhe que cai na prova.
- Sem bordões: "na prática", "ou seja", "isto é", "imagine que", "em outras palavras", "vamos começar", "agora vem", "guarde", "atenção", "a banca gosta de" e "a prova cobra" aparecem no máximo uma vez cada no que você escrever agora, e de preferência nenhuma. Varie o começo das seções e dos parágrafos.
- Dinâmica: alterne regra, situação concreta e a dúvida que o aluno teria, respondida na hora. Pelo menos uma situação concreta por seção, curta, com pessoas ou a rotina do cargo, entrando direto na situação ("Maria se recusa a assinar o recibo: …").
- Frases curtas (em geral até 20 palavras) e na ordem direta, um assunto por parágrafo. Lista longa da lei vira frases separadas ou só os itens que caem. Nada de juridiquês ou palavra rebuscada ("outrossim", "destarte", "consoante", "ex vi", "mister", "hodiernamente") nem latim sem tradução.
- Simplificar a linguagem nunca muda o conteúdo: prazos, números, sujeitos e exceções continuam exatos, como no texto da lei.`;
// Temas que o estudante já concluiu: só no prompt, fora da chave do cache. A apostila é compartilhada, então o efeito é
// só dispensar definições (quem ainda não viu o termo tem o dicionário na tela); nunca deixar conteúdo do tema de fora.
export const MAX_STUDIED = 40;
export const studiedNote = (titles: string[]) => {
  const t = [...new Set(titles.map((x) => x.trim()).filter(Boolean))].slice(0, MAX_STUDIED);
  return t.length ? `Temas que o aluno já estudou (use os termos deles sem definir; não deixe de fora nenhum ponto do tema desta sessão por causa desta lista):\n${t.map((x) => `- ${x.slice(0, 120)}`).join('\n')}` : '';
};
const REVIEW_VOICE = `Linguagem (obrigatório): cada item continua curto, de uma linha, mas em palavras simples, como o professor resumiria no quadro. Termo técnico vem com o significado em poucas palavras quando não for óbvio (ex.: "citação = aviso oficial do processo"). Nada de juridiquês. Prazos, números e exceções exatos, como na lei.`;
const L = REVIEW_LIMITS;
const REVIEW_RULES = `- Revisão curta: nada de texto corrido nem questões de fixação. Cada item cabe numa linha. Não repita a mesma informação em campos diferentes.
- introducao: 1 frase. objetivos, secoes e questoes: vazios.
- esquema: vazio (o mapa do tema é a ficha).
- ficha: a folha de uma página do tema, que o aluno estuda sozinha antes da prova. Tudo curto, concreto e exato como na lei:
  - conceito_chave: a ideia central em 1 ou 2 frases, com os artigos. subtitulo: o que o tema trata, em até 7 palavras.
  - blocos: exatamente 4, na lógica do tema (ex.: conceito, espécies, requisitos, exceções, prazos, consequências, procedimento), cada um com nome de até 3 palavras e 2 a 4 frases curtas com a regra e o artigo. Frases, não palavras soltas: "Prisão em qualquer dia e hora, respeitado o domicílio" e não "dia e hora". Em cada frase, 1 ou 2 termos-chave (o que a banca troca: prazo, sujeito, condição, exceção) entre **duplo asterisco**.
  - icone (do centro e de cada bloco): o da lista que melhor representa a ideia; blocos com ícones diferentes entre si.
  - sintese: a lógica do tema numa fórmula de uma linha com + e →, em maiúsculas, de 2 a 5 termos ("ENTES AUTÔNOMOS + REGRAS DE ALTERAÇÃO = CF, ART. 18").
  - como_cai: uma afirmação no estilo da banca para julgar, com a explicação (1 frase, com o artigo) e só então o gabarito, Certo ou Errado, coerente com a explicação.
  - distincao: os dois institutos, termos ou situações que a banca mais confunde no tema ("Literal × Inferência"), e a diferença em até 2 frases.
  - exemplo: uma situação concreta do dia a dia ou da rotina do cargo e a solução, 1 frase cada.
  - pegadinha: a afirmação errada mais típica da banca sobre o tema, entre aspas, e por que está errada (1 frase, com o artigo). Diferente de como_cai e dos gatilhos.
  - passo_mental: 3 a 5 passos curtos, com verbo no imperativo, para resolver uma questão do tema ("Identifique o ente", "Confira a consulta popular", "Escolha a espécie de lei").
  - para_fixar: 3 perguntas curtas de autoteste, cada uma com resposta única que está na ficha.
- mnemonicos: 1 a ${L.mnemonicos}, só para listas, requisitos, ordens ou prazos que estejam nos trechos de lei ou no conteúdo do edital. Prefira siglas ou frases já usadas por concurseiros quando existirem; senão, crie uma curta e fácil de lembrar. A explicacao decifra cada letra ou palavra. Nunca force: sem lista ou sequência que peça mnemônico, deixe vazio.
- gatilhos: 4 a ${L.gatilhos} situações típicas de enunciado, cada uma escrita como pergunta direta e completa, que o aluno entende sem ler o resto da revisão (cada gatilho aparece sozinho num cartão). A resposta começa pela conclusão e depois dá a regra em poucas palavras, com o artigo. Ex.: pista "A vítima pode desistir da representação depois de oferecida a denúncia?", resposta "Não. A representação é irretratável depois de oferecida a denúncia (CPP, art. 25)."; pista "Funcionário que se apropria de bem que tem a posse em razão do cargo comete qual crime?", resposta "Peculato-apropriação (CP, art. 312, caput)." Nunca uma pista solta, sem verbo ou sem pergunta.
- memorizar: até ${L.memorizar} itens. quadros: 0 ou 1, enxuto. legislacao: até ${L.legislacao} artigos-chave, com comentário de 1 frase.
- pontos_banca e pegadinhas: até ${L.pontos_banca} cada. resumo: 5 a ${L.resumo} tópicos.
- perguntas: ${L.perguntas} perguntas de recordação ativa (o aluno tenta responder de cabeça), específicas, com uma única resposta certa, e que se entendem sozinhas; resposta de 1 frase, começando pela conclusão.`;

// format: formato predominante da banca na matéria ('certo e errado' ou múltipla escolha), para as questões de fixação.
// duties/otherRoles: atribuições do cargo no edital e os outros cargos dele, para a apostila não descrever outro cargo.
// part: na completa e no aprofundamento, 'texto' (sem as questões da banca) ou 'pratica'; a revisão curta sai numa
// chamada só.
// stage: instrução da etapa quando o texto é escrito em partes (guideStage, reviewStage); substitui a da parte.
export function guidePrompt(p: { depth: GuideDepth; banca: string; cargo: string; subject: string; title: string; topics: string[]; law: GuideSource[]; juris?: GuideJuris[]; fontes?: GuideSource[]; boardQuestions?: BoardQuestion[]; format?: string; duties?: string; otherRoles?: string[]; part?: 'texto' | 'pratica'; stage?: string; notes?: string[] }) {
  const full = p.depth !== 'revisao', deep = p.depth === 'aprofundamento', view = p.depth === 'completa' && isViewTitle(p.title), board = p.boardQuestions ?? [], ce = /certo/i.test(p.format ?? '');
  const juris = p.juris ?? [], fontes = p.fontes ?? [];
  const texto = !full || p.part !== 'pratica', pratica = !full || p.part !== 'texto';
  const step = p.stage ? p.stage : !full ? '' : p.part === 'texto'
    ? 'Nesta parte, escreva só o texto da apostila (título, introdução, objetivos, mapa, seções, quadros e lei comentada). Questões de fixação, perguntas, pegadinhas e o resto são feitos em separado.'
    : p.part === 'pratica' ? 'Nesta parte, o texto explicativo é feito em separado: monte só a prática e a revisão do tema (o que memorizar, o que mais cai, pegadinhas, resumo, questões de fixação, perguntas e como a banca cobra cada assunto), cobrindo os pontos principais do tema e dos trechos de lei.' : '';
  return `Você é professor especialista em concursos públicos brasileiros, autor de material de cursinho que aprova. ${deep ? 'Escreva o aprofundamento do tema para quem já estudou a base e quer subir o acerto (cerca de 20 minutos de leitura antes de questões difíceis).' : full ? 'Escreva uma apostila completa, para quem está começando o tema (cerca de 20 minutos de leitura antes de resolver questões).' : 'Monte a revisão curta do tema: uma folha de memorização para quem já estudou (cerca de 5 minutos), sem texto corrido.'}${step ? ` ${step}` : ''}
Concurso: ${p.cargo || 'não informado'}${p.banca ? `, banca ${p.banca}` : ''}.
${roleContext(p.cargo, p.duties, p.otherRoles)}
Matéria: ${p.subject}
Tema da sessão: ${p.title}
Item do edital de onde o tema saiu (só contexto; pode citar assuntos de outras sessões): ${p.topics.join(' | ') || '—'}
${p.law.length ? `Trechos oficiais da lei (lei seca, única fonte legal permitida):\n${p.law.map((l) => `[${l.ref}] ${l.text}`).join('\n\n')}` : 'Nenhum trecho de lei foi fornecido para este tema.'}
${juris.length ? `Jurisprudência oficial do STF e do STJ sobre esses artigos (texto publicado pelo tribunal; única jurisprudência permitida):\n${juris.map((j) => `[${j.ref}] ${j.text}`).join('\n\n')}` : ''}
${fontes.length ? `Trechos de obras de licença aberta sobre o tema (referência de conteúdo):\n${fontes.map((f) => `[${f.ref}] ${f.text}`).join('\n\n')}` : ''}
${(p.notes ?? []).filter(Boolean).join('\n')}
${p.part === 'texto' ? '' : board.length ? `Questões reais da banca ${p.banca} sobre o tema (amostra, não o total):\n${board.map((q, i) => `Q${i + 1} (${[q.assunto, q.ano].filter(Boolean).join(', ')}): ${q.enunciado.slice(0, BOARD_TEXT_MAX)}${q.alternativas.length ? `\n${q.alternativas.map((a) => a.slice(0, BOARD_OPTION_MAX)).join(' | ')}` : ''}`).join('\n\n')}` : 'Nenhuma questão real da banca foi fornecida.'}
Regras obrigatórias:
- Quando o tema tratar do cargo (atribuições, rotina, conduta), use as atribuições do edital acima como base e não descreva funções de outros cargos. Sem atribuições informadas, fique no que o nome do cargo e o conteúdo do edital indicam, sem inventar funções.
- Escreva só sobre o "Tema da sessão", e dê à apostila um título sobre ele. O item do edital costuma ser maior que o tema (ex.: tema "Substantivos e adjetivos" num item que cita todas as classes de palavras) e pode listar assuntos e leis de outras sessões: ignore o que não pertence ao tema. Trecho de lei que não trate do tema também fica de fora.
- Cite artigos SOMENTE dos trechos fornecidos, no formato do colchete (ex.: "CP, art. 312"). Se não houver trecho, não cite números de artigos.
${juris.length
    ? '- Jurisprudência: cite SOMENTE os itens fornecidos, pelo nome do colchete (ex.: "Súmula 17/STJ"), onde explicarem o assunto da seção, e no comentário do artigo a que se referem. Reproduza o sentido do enunciado sem acrescentar regras nem exceções. Não cite outras súmulas, teses, julgados, autores ou posições doutrinárias. Não invente leis, prazos ou números.'
    : '- Não cite jurisprudência, súmulas, autores ou posições doutrinárias. Não invente leis, prazos ou números.'}
- Siga o texto da lei fornecido; ele é a versão vigente.
${fontes.length ? '- Trechos de obras abertas: use como referência do conteúdo e, quando divergirem da sua memória, siga os trechos. Explique com suas palavras, sem copiar frases, e cite a obra no formato do colchete (ex.: "Guia do Writer 7.1, p. 45") onde seguir uma explicação dela.' : ''}
${!full ? REVIEW_RULES : [texto && (deep ? DEEP_TEXT : view ? VIEW_TEXT : FULL_TEXT), pratica && (deep ? DEEP_PRACTICE : FULL_PRACTICE)].filter(Boolean).join('\n')}
${full ? voiceRules(deep) : REVIEW_VOICE}
${full && texto ? CASE_RULES(ce, p.banca) : ''}
${texto ? '- quadros: compare só o que a banca costuma confundir (espécies, prazos, requisitos, diferenças entre institutos). Sem quadro se o tema não tiver o que comparar.' : ''}
${pratica ? '- memorizar: só números, prazos, quóruns e listas que estejam nos trechos de lei ou no conteúdo do edital, nunca de memória. Vazio se não houver.' : ''}
${full && pratica ? `- questoes: inéditas, ${ce ? 'no formato certo ou errado (alternativas vazias; gabarito "C" ou "E")' : 'de múltipla escolha com 5 alternativas (gabarito A a E)'}, no estilo ${board.length ? 'das questões reais fornecidas' : `da ${p.banca || 'banca'}`}, cobrando os pontos principais do tema. Uma única resposta correta, sem ambiguidade; o comentário explica o gabarito pela apostila ou pelo artigo fornecido. ${MARK_RULE}` : ''}
${texto ? '- legislacao: comente os artigos fornecidos mais importantes para a prova (ref exatamente como no colchete).' : ''}
${pratica ? `- pontos_banca e pegadinhas: o que costuma cair e as confusões comuns${p.banca ? ` da ${p.banca}` : ''}.` : ''}
- ${!full ? 'secoes: vazio.' : p.part === 'texto' ? 'secoes: só título, prioridade, texto e casos, com exemplos vazio (o "como a banca cobra" vem na etapa seguinte).' : board.length ? `${p.part === 'pratica' ? 'cobranca' : 'secoes[].como_banca_cobra'}: diga como as questões fornecidas abordam ${p.part === 'pratica' ? 'cada assunto' : 'o assunto da seção'} (letra da lei, caso prático, conceito, exceção, tipo de distrator). Só o que se observa nelas: sem percentuais, sem "sempre" ou "nunca", sem copiar enunciados. Deixe de fora o que nenhuma questão trata. As questões são só amostra de estilo, nunca fonte do conteúdo.` : `${p.part === 'pratica' ? 'cobranca' : 'secoes[].como_banca_cobra'}: deixe vazio.`}
- Sem markdown${full ? '' : ', exceto o **destaque** pedido nos blocos da ficha'}.`.replace(/\n{2,}/g, '\n');
}

// Fontes legais da sessão: as leis citadas (com artigos) e os trechos carregados do banco.
// `extra`: normas enviadas pelo estudante (PDF), que valem como leis do registro para ele.
export const sourceRef = (lawKey: string, label: string, extra: LawEntry[] = []) => `${lawByKey(lawKey, extra)?.short ?? lawKey}, art. ${label}`;

export interface ProvidedArticle { lawKey: string; label: string; num: number; suffix: string }

// Artigos citados no texto (ex.: "art. 312 do CP") que não caem nas fontes fornecidas.
export function unverifiedLawRefs(text: string, provided: ProvidedArticle[], subject = '', extra: LawEntry[] = []) {
  const unverified: string[] = [];
  for (const r of findLawRefs(text, subject, extra) as LawRef[]) {
    for (const range of r.ranges) {
      for (let n = range.from; n <= Math.min(range.to, range.from + 50); n++) {
        const ok = provided.some((p) => p.lawKey === r.law && p.num === n && inRanges([range], p.num, p.suffix));
        if (!ok) unverified.push(`${lawByKey(r.law, extra)?.short ?? r.law}, art. ${n}`);
      }
    }
  }
  return [...new Set(unverified)];
}

// Confere as citações: refs da seção "legislacao" precisam ser fontes fornecidas; artigos citados no texto
// precisam cair nos intervalos fornecidos. Devolve as citações não verificáveis.
export function verifyGuide(g: Guide, provided: ProvidedArticle[], subject = '', extra: LawEntry[] = [], juris: GuideJuris[] = []) {
  const refs = new Set(provided.map((p) => sourceRef(p.lawKey, p.label, extra).toLowerCase()));
  const legislacao = g.legislacao.filter((l) => refs.has(l.ref.trim().toLowerCase()));
  // Casos incompletos saem; os demais ficam presos aos parágrafos que a seção tem (contados como a tela os mostra:
  // cada linha é um parágrafo).
  const secoes = g.secoes.map((s) => ({ ...s, casos: cleanCases(s.casos, s.texto.split(/\n\s*\n|\n/).filter((x) => x.trim()).length, missingMark) as Guide['secoes'][number]['casos'] }));
  const text = guideCitationText({ ...g, secoes });
  return { guide: { ...g, secoes, legislacao }, unverified: [...unverifiedLawRefs(text, provided, subject, extra), ...unverifiedPrecedents(text, juris)], droppedRefs: g.legislacao.length - legislacao.length };
}

// Todo o texto da apostila em que pode haver citação de artigo (a conferência e os artigos relacionados leem o mesmo).
// Campos ausentes (apostilas antigas, revisão curta) contam como vazios.
export function guideCitationText(g: Partial<ReviewGuide>) {
  return [...fichaText(g.ficha),
    g.introducao ?? '', ...(g.objetivos ?? []), ...(g.esquema ?? []).flatMap((e) => [e.topico, ...e.itens]), ...(g.secoes ?? []).flatMap((s) => [s.texto, ...(s.exemplos ?? []), ...casesText(s.casos), s.como_banca_cobra ?? '']),
    ...(g.quadros ?? []).flatMap((q) => q.linhas.flat()), ...(g.legislacao ?? []).map((l) => l.comentario), ...(g.memorizar ?? []), ...(g.mnemonicos ?? []).flatMap((m) => [m.alvo, m.mnemonico, m.explicacao]),
    ...(g.gatilhos ?? []).flatMap((x) => [x.pista, x.resposta]), ...(g.pontos_banca ?? []), ...(g.pegadinhas ?? []), ...(g.resumo ?? []),
    ...(g.questoes ?? []).flatMap((q) => [q.enunciado, ...q.alternativas, q.comentario]), ...(g.perguntas ?? []).flatMap((q) => [q.pergunta, q.resposta]),
  ].join('\n');
}

// Chave de reaproveitamento: mesmo tema, mesmas fontes, mesma profundidade e versão do prompt.
// O título da sessão entra porque um tópico do edital pode cobrir várias sessões com temas diferentes. Como a IA
// escreve títulos diferentes a cada cronograma, o reaproveitamento entre planos fica com pickSimilarGuide.
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export const topicKeys = (topics: string[]) => [...new Set(topics.map(norm).filter(Boolean))].sort();
// Palavras do título que indicam o tema, sem artigos entre parênteses.
export const titleKeys = (title: string) => [...new Set(norm(title.replace(/\([^)]*\)/g, ' ')).split(' ').filter((w) => w.length > 3))].sort();
// Fontes da apostila (artigos e, no nível superior, jurisprudência): também decidem o reaproveitamento entre sessões,
// então uma apostila com jurisprudência não serve a quem não a tem, e vice-versa.
export const lawKeys = (law: GuideSource[], juris: GuideSource[] = []) => [...new Set([...law, ...juris].map((l) => l.ref))].sort();

// Tema que depende do cargo (atribuições, rotina, funções): a apostila é do cargo e não serve para outro, mesmo com o mesmo tema.
// "Atribuições" de instituição ou autoridade (do STF, do Presidente, do Ministério Público) e "da função jurisdicional" são
// conteúdo comum: antes contavam como tema do cargo, e os vídeos exigiam o nome do cargo no título (só vinham vídeos
// genéricos sobre o cargo).
const ROLE_INST = 'stf|stj|tst|tse|stm|tcu|tce|cnj|cnmp|agu|cvm|supremo|superior|tribunal|tribunais|congresso|senado|camara|presidente|vice|ministerio|ministro|conselho|poder|poderes|uniao|estados?|municipios?|distrito|defensoria|advocacia|procuradoria|policia|juiz|juizes|magistrad[a-z]*|delegad[a-z]*|orgaos?|entes?|agencias?|autoridades?|banco|comissao|comissoes|mesa|governador|prefeito|justica|forcas';
const ROLE_LINK = 'd[oa]s?|e|a[os]?|conferidas?|constitucionais|institucionais|legais|privativas?|exclusivas?|competencias?|responsabilidades';
const ROLE_TOPIC = new RegExp(String.raw`\b(?:do|ao|d?esse|d?este|seu) cargo\b|rotina funcional|\batribuic(?:ao|oes)\b(?!(?: (?:${ROLE_LINK}))+ (?:${ROLE_INST})\b)`);
export const roleSpecific = (p: { title?: string; topics: string[] }) => ROLE_TOPIC.test(norm([p.title ?? '', ...p.topics].join(' ')));

// Jurisprudência só entra na chave quando há (apostila de nível superior): as chaves das demais não mudam.
export function guideCacheKey(p: { depth: GuideDepth; subject: string; title?: string; topics: string[]; law: GuideSource[]; juris?: GuideSource[]; fontes?: GuideSource[]; banca: string; cargo?: string }) {
  const s = JSON.stringify([guideVersion(p.depth), p.depth, norm(p.banca), norm(p.subject), titleKeys(p.title ?? ''), topicKeys(p.topics), p.law.map((l) => l.ref + '|' + l.text.length).sort(),
    ...(roleSpecific(p) ? [norm(p.cargo ?? '')] : []), ...(p.juris?.length ? [p.juris.map((j) => j.ref).sort()] : []), ...(p.fontes?.length ? [{ fontes: p.fontes.map((f) => f.ref).sort() }] : [])]);
  let h1 = 0x811c9dc5, h2 = 0;
  for (let i = 0; i < s.length; i++) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619) >>> 0; h2 = (h2 * 31 + s.charCodeAt(i)) >>> 0; }
  return `${h1.toString(16)}${h2.toString(16)}`;
}

// Semelhança entre conjuntos (0–1).
const jaccard = (a: string[], b: string[]) => {
  if (!a.length && !b.length) return 1;
  const sb = new Set(b), inter = a.filter((x) => sb.has(x)).length;
  return inter / (a.length + b.length - inter);
};
// Apostila já existente que serve para este tema: mesmos artigos (≥ 80%) e tópicos parecidos (≥ 50%);
// sem lei, os tópicos precisam coincidir (≥ 80%). Devolve o índice da melhor ou -1.
export function pickSimilarGuide(target: { title?: string; topics: string[]; law: string[] }, candidates: { title?: string; topic_keys: string[]; sources: string[] }[]) {
  let best = -1, bestScore = 0;
  const title = titleKeys(target.title ?? '');
  candidates.forEach((c, i) => {
    const t = jaccard(target.topics, c.topic_keys), l = jaccard(target.law, c.sources), n = jaccard(title, titleKeys(c.title ?? ''));
    const ok = n >= 0.5 && (target.law.length ? l >= 0.8 && t >= 0.5 : !c.sources.length && t >= 0.8);
    const score = l * 2 + t + n;
    if (ok && score > bestScore) { best = i; bestScore = score; }
  });
  return best;
}

// Leis citadas no tema que não estão no registro (ex.: leis estaduais): a apostila avisa que não há texto oficial integrado.
export function unlistedLaws(text: string): string[] {
  const listed = new Set(findLawRefs(text).map((r) => lawByKey(r.law)?.short));
  const out = new Set<string>();
  for (const m of text.matchAll(/\bLei(?:\s+Complementar)?\s*(?:Estadual\s*)?(?:n[º°o.]*\s*)?(\d{1,2}\.?\d{3})(?:\s*\/\s*(\d{2,4}))?/gi)) {
    const label = `Lei ${m[1]}${m[2] ? '/' + m[2] : ''}`;
    if (!findLawRefs(m[0]).length && !listed.has(label)) out.add(label);
  }
  // "provimento" solto é forma de ingresso no cargo: como norma, vem com número ou órgão.
  for (const m of text.matchAll(/\b(Resolução|Regimento|Normas da Corregedoria|Provimento\s+(?:n[º°o.]*\s*\d|CG\b|\d))[^,;.)]{0,40}/gi)) out.add(m[0].trim());
  return [...out];
}
