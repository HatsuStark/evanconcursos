// Aprender por Questões: o que a IA gera (roteiro, perguntas, conferência, correção de resposta escrita e perguntas de
// revisão) e as verificações feitas antes de mostrar qualquer pergunta. O motor da aula fica em shared/domain/tutor.ts.
import { z } from 'zod';
import { MARK_RULE, missingMark } from './marks.ts';
import { unverifiedLawRefs, type ProvidedArticle } from './guide.ts';
import type { LawEntry } from '../legal/registry.ts';
import { LETTERS, matchesText, normalizeAnswer, type ConceptScheme, type TutorConcept, type TutorLesson, type TutorQuestion, type WorkedExample } from '../domain/tutor.ts';

// v2: explicação autossuficiente (cartão do modo iniciante), construção com andaime, regras de distratores e de
// certo/errado, alternativas embaralhadas no servidor.
// v3: distratores para responder lacuna e resposta curta sem digitar. v4: exemplo resolvido antes da aplicação.
// v5: mnemônico e esquema visual (comparação ou passos) por conceito.
// v6: etapa de desafio (3 perguntas difíceis no nível da banca, para quem está indo bem) e verificação final mais exigente
// (casos e comparações, nada de definição): nas aulas v5, 9 em 10 acertos de primeira até na verificação final.
// As regras de distratores fortes (OPTION_RULES) entraram sem trocar a versão da aula: trocar invalidaria todo o cache.
// review-v4: distratores fortes e enunciado de lacuna/curta que não lista as opções (pergunta binária vira C/E).
export const TUTOR_PROMPT_VERSION = 'tutor-v7';
export const TUTOR_REVIEW_VERSION = 'tutor-review-v4';
export const TUTOR_GRADE_VERSION = 'tutor-grade-v1';
export const TUTOR_PICK_VERSION = 'tutor-pick-v1';

export interface TutorSource { ref: string; text: string }
export interface TutorInput { banca: string; cargo: string; subject: string; title: string; topics: string[]; law: TutorSource[]; format: string }

// ---------- Schemas ----------

const Conceito = z.object({
  id: z.string().describe('c1, c2, c3… na ordem de ensino.'),
  nome: z.string().describe('Nome curto do conceito (até 8 palavras).'),
  essencial: z.string().describe('A ideia central em 1 ou 2 frases, como o candidato deve lembrar.'),
  explicacao: z.string().describe('Explicação didática autossuficiente (3 a 5 frases): a regra, o porquê e o detalhe que a prova cobra. Quem nunca viu o tema precisa entender só com ela.'),
  outro_jeito: z.string().describe('Exemplo concreto do conceito aplicado (um caso com personagens, órgãos ou situações reais) ou analogia do cotidiano, em até 3 frases.'),
  base: z.string().describe('Dispositivo legal fornecido que fundamenta o conceito, exatamente como no colchete (ex.: "CF, art. 37"); vazio se não houver.'),
  mnemonico: z.string().describe('Mnemônico ou frase curta para lembrar (até 15 palavras), só se for natural e correto; vazio se não houver um bom.'),
  esquema: z.object({
    tipo: z.enum(['comparacao', 'passos', 'nenhum']),
    titulo: z.string().describe('Título curto do esquema.'),
    colunas: z.array(z.string()).describe('comparacao: cabeçalhos (3 ou 4), o primeiro é o aspecto comparado (ex.: "Aspecto"); demais: vazio.'),
    linhas: z.array(z.array(z.string())).describe('comparacao: 2 a 5 linhas, cada uma com uma célula por coluna (até 8 palavras cada); demais: vazio.'),
    itens: z.array(z.string()).describe('passos: 3 a 6 etapas na ordem (até 12 palavras cada); demais: vazio.'),
  }).describe('Síntese visual do conceito para o candidato fixar num olhar.'),
});
export const TutorOutline = z.object({
  titulo: z.string(),
  conceitos: z.array(Conceito).describe('4 a 7 conceitos, do fundamento às diferenças, exceções e aplicações.'),
});
export type TutorOutline = z.infer<typeof TutorOutline>;

// Roteiro em duas chamadas: o esqueleto (curto, sai em segundos) já basta para as perguntas, que são pedidas em paralelo
// com o resto do conceito (explicação, exemplo, mnemônico e esquema). Numa chamada só, o roteiro inteiro levava 30 a 80 s
// antes de qualquer pergunta começar.
export const TutorSkeleton = z.object({
  titulo: z.string(),
  conceitos: z.array(Conceito.pick({ id: true, nome: true, essencial: true, base: true })).describe('4 a 7 conceitos, do fundamento às diferenças, exceções e aplicações.'),
});
export type TutorSkeleton = z.infer<typeof TutorSkeleton>;
export const TutorDetails = z.object({
  conceitos: z.array(Conceito.pick({ id: true, explicacao: true, outro_jeito: true, mnemonico: true, esquema: true })).describe('Um item por conceito do roteiro, com o mesmo id.'),
});
export type TutorDetails = z.infer<typeof TutorDetails>;

const Questao = z.object({
  id: z.string(),
  etapa: z.enum(['diagnostico', 'construcao', 'reforco', 'aplicacao', 'desafio', 'fixacao', 'final', 'revisao']),
  conceito: z.string().describe('id do conceito cobrado.'),
  estilo: z.enum(['conceito', 'situacao', 'erro', 'comparacao', 'aplicacao']),
  formato: z.enum(['multipla', 'certo_errado', 'lacuna', 'curta', 'ordenacao']),
  enunciado: z.string(),
  alternativas: z.array(z.string()).describe('multipla: 4 ou 5 opções, sem letra no início; ordenacao: 3 a 6 itens NA ORDEM CORRETA; demais: vazio.'),
  gabarito: z.string().describe('multipla: letra (A, B…); certo_errado: "C" ou "E"; lacuna/curta: a resposta esperada, curta; ordenacao: vazio.'),
  aceitas: z.array(z.string()).describe('lacuna/curta: outras formas corretas de escrever a resposta (sinônimos, siglas); demais: vazio.'),
  relembrar: z.string().describe('A regra que a pergunta cobra, em 2 ou 3 frases simples, para o candidato que pedir para relembrar o conceito: enuncia a regra sem aplicá-la ao caso do enunciado e sem apontar alternativa, C/E ou a palavra da lacuna.'),
  explicacao: z.string().describe('Por que o gabarito está certo, em até 4 frases, citando a base quando houver.'),
  erros: z.array(z.string()).describe('multipla: para cada alternativa, na mesma ordem, por que está errada (vazio na correta); demais: vazio.'),
  distratores: z.array(z.string()).describe('lacuna/curta: 3 respostas ERRADAS plausíveis, do mesmo tipo e tamanho da correta (termos que o candidato confunde); demais: vazio.'),
});
export const TutorQuestions = z.object({ questoes: z.array(Questao) });
export type TutorQuestions = z.infer<typeof TutorQuestions>;

const Exemplo = z.object({
  conceito: z.string().describe('id do conceito aplicado.'),
  caso: z.string().describe('Situação-problema concreta, no estilo da prova, com personagens, órgãos e fatos (até 5 frases).'),
  passos: z.array(z.object({
    pergunta: z.string().describe('O que o candidato deve se perguntar neste passo, de forma genérica (serve para outros casos). Ex.: "Quem praticou o ato e com qual competência?"'),
    resposta: z.string().describe('A resposta desse passo aplicada ao caso, com a regra que a sustenta (até 2 frases).'),
  })).describe('3 a 5 passos do raciocínio, na ordem.'),
  conclusao: z.string().describe('A solução do caso em 1 ou 2 frases.'),
});
// Segunda parte da aula: as perguntas e o exemplo resolvido mostrado antes da aplicação.
export const TutorPractice = TutorQuestions.extend({ exemplo: Exemplo });
export type TutorPractice = z.infer<typeof TutorPractice>;

export const TutorVerdicts = z.object({
  avaliacoes: z.array(z.object({
    id: z.string(), aprovada: z.boolean(), motivo: z.string(),
    relembrar_ruim: z.boolean().describe('true se o "Relembrar" tem regra errada, contradiz o gabarito ou aponta a resposta explicitamente.'),
  })),
});
export type TutorVerdicts = z.infer<typeof TutorVerdicts>;

// Questões reais do banco que treinam cada conceito da aula (ligação da aula com o treino para a prova).
export const TutorPicks = z.object({
  escolhas: z.array(z.object({ conceito: z.string(), questoes: z.array(z.string()).describe('ids das questões, as mais diretas primeiro.') })),
});
export type TutorPicks = z.infer<typeof TutorPicks>;

export const TutorGrade = z.object({ correta: z.boolean(), comentario: z.string().describe('Até 2 frases: o que faltou ou o que acertou.') });
export type TutorGrade = z.infer<typeof TutorGrade>;

const js = (s: z.ZodType) => z.toJSONSchema(s, { target: 'draft-7' });
export const tutorOutlineJsonSchema = () => js(TutorOutline);
export const tutorSkeletonJsonSchema = () => js(TutorSkeleton);
export const tutorDetailsJsonSchema = () => js(TutorDetails);
export const tutorQuestionsJsonSchema = () => js(TutorQuestions);
export const tutorPracticeJsonSchema = () => js(TutorPractice);
export const tutorVerdictsJsonSchema = () => js(TutorVerdicts);
export const tutorGradeJsonSchema = () => js(TutorGrade);
export const tutorPicksJsonSchema = () => js(TutorPicks);

// ---------- Prompts ----------

const context = (p: TutorInput) => `Concurso: ${p.cargo || 'não informado'}${p.banca ? `, banca ${p.banca}` : ''}.
Matéria: ${p.subject}
Tema da sessão: ${p.title}
Item do edital (só contexto; pode citar assuntos de outras sessões): ${p.topics.join(' | ') || '—'}
${p.law.length ? `Trechos oficiais da lei (lei seca vigente, única fonte legal permitida):\n${p.law.map((l) => `[${l.ref}] ${l.text}`).join('\n\n')}` : 'Nenhum trecho de lei foi fornecido para este tema.'}`;

const SOURCE_RULES = (p: TutorInput) => `- Fique só no "Tema da sessão"; o que o item do edital trouxer de outros temas fica de fora.
- ${p.law.length ? 'Cite artigos SOMENTE dos trechos fornecidos, no formato do colchete, e siga o texto deles (é a versão vigente).' : 'Não cite números de artigos nem de leis.'}
- Não cite jurisprudência, súmulas, autores ou posições doutrinárias. Não invente leis, prazos, números ou exceções.
- Ponto controvertido ou que você não consegue fundamentar com segurança: deixe de fora.`;

export function tutorOutlinePrompt(p: TutorInput) {
  return `Você é professor especialista em concursos públicos brasileiros e vai ENSINAR o tema por meio de perguntas (aprendizagem ativa), para um candidato que talvez nunca tenha estudado o assunto.
${context(p)}
Primeiro, monte o roteiro pedagógico: os conceitos que o candidato precisa dominar para resolver as questões da prova, na ordem em que devem ser ensinados — fundamento, regras, diferenças importantes, exceções e aplicações práticas. Priorize o que a ${p.banca || 'banca'} mais cobra.
Regras:
- 4 a 7 conceitos, cada um ensinável em 2 ou 3 perguntas. Juntar ideias pequenas é melhor que fragmentar.
- Cada conceito pode depender só dos anteriores no roteiro (comece pelo que dá base aos outros).
- explicacao é lida antes da primeira pergunta por quem nunca estudou o tema: defina os termos técnicos na primeira vez que aparecem e diga por que a regra existe. Linguagem simples, direta e motivadora, sem enrolação.
- outro_jeito traz um exemplo concreto aplicado (de preferência um caso parecido com os da prova) ou uma analogia; não repita a explicação com outras palavras.
- Inclua, quando houver, a diferença ou exceção que a banca mais usa como pegadinha.
- esquema: comparacao quando o conceito se distingue de um instituto vizinho ou tem regra e exceção (lado a lado, o que muda em cada um); passos quando é procedimento, sequência ou fases; nenhum quando um esquema não ajudaria. Células e itens curtos, sem repetir a explicação. Pelo menos metade dos conceitos com esquema.
- mnemonico: só quando ajuda de verdade a lembrar uma lista, uma ordem ou uma distinção (acrônimo cujas letras batem com os termos, rima ou associação). Nunca force; vazio é melhor que um mnemônico ruim.
${SOURCE_RULES(p)}
- Sem markdown.`.replace(/\n{2,}/g, '\n');
}

// Esqueleto do roteiro: os mesmos critérios de escolha e ordem, só com nome, ideia central e base de cada conceito.
export function tutorSkeletonPrompt(p: TutorInput) {
  return `Você é professor especialista em concursos públicos brasileiros e vai ENSINAR o tema por meio de perguntas (aprendizagem ativa), para um candidato que talvez nunca tenha estudado o assunto.
${context(p)}
Monte o roteiro pedagógico: os conceitos que o candidato precisa dominar para resolver as questões da prova, na ordem em que devem ser ensinados — fundamento, regras, diferenças importantes, exceções e aplicações práticas. Priorize o que a ${p.banca || 'banca'} mais cobra. Por enquanto, só o nome, a ideia central (essencial) e a base legal de cada conceito.
Regras:
- 4 a 7 conceitos, cada um ensinável em 2 ou 3 perguntas. Juntar ideias pequenas é melhor que fragmentar.
- Cada conceito pode depender só dos anteriores no roteiro (comece pelo que dá base aos outros).
- Inclua, quando houver, a diferença ou exceção que a banca mais usa como pegadinha.
${SOURCE_RULES(p)}
- Sem markdown.`.replace(/\n{2,}/g, '\n');
}

// Resto de cada conceito do esqueleto, pedido em paralelo com as perguntas.
export function tutorDetailsPrompt(p: TutorInput, skeleton: OutlineLike) {
  return `Você é professor especialista em concursos públicos brasileiros e vai ENSINAR o tema por meio de perguntas (aprendizagem ativa), para um candidato que talvez nunca tenha estudado o assunto.
${context(p)}
Roteiro da aula (conceitos na ordem de ensino):
${outlineText(skeleton)}
Para cada conceito do roteiro (mesmo id), escreva o material de ensino:
- explicacao é lida antes da primeira pergunta por quem nunca estudou o tema: defina os termos técnicos na primeira vez que aparecem e diga por que a regra existe. Linguagem simples, direta e motivadora, sem enrolação. Fiel à ideia central do roteiro.
- outro_jeito traz um exemplo concreto aplicado (de preferência um caso parecido com os da prova) ou uma analogia; não repita a explicação com outras palavras.
- esquema: comparacao quando o conceito se distingue de um instituto vizinho ou tem regra e exceção (lado a lado, o que muda em cada um); passos quando é procedimento, sequência ou fases; nenhum quando um esquema não ajudaria. Células e itens curtos, sem repetir a explicação. Pelo menos metade dos conceitos com esquema.
- mnemonico: só quando ajuda de verdade a lembrar uma lista, uma ordem ou uma distinção (acrônimo cujas letras batem com os termos, rima ou associação). Nunca force; vazio é melhor que um mnemônico ruim.
${SOURCE_RULES(p)}
- Sem markdown.`.replace(/\n{2,}/g, '\n');
}

// Esqueleto + material de cada conceito. Conceito sem material fica com a ideia central como explicação (a aula
// continua ensinável); sem material nenhum, null (a aula não começa sem as explicações).
export function mergeDetails(skeleton: TutorSkeleton, details: TutorDetails | null): TutorOutline | null {
  const by = new Map((details?.conceitos ?? []).map((d) => [d.id, d]));
  if (!skeleton.conceitos.some((c) => by.get(c.id)?.explicacao.trim())) return null;
  const none = { tipo: 'nenhum' as const, titulo: '', colunas: [], linhas: [], itens: [] };
  return {
    titulo: skeleton.titulo,
    conceitos: skeleton.conceitos.map((c) => {
      const d = by.get(c.id);
      return { ...c, explicacao: d?.explicacao.trim() || c.essencial, outro_jeito: d?.outro_jeito ?? '', mnemonico: d?.mnemonico ?? '', esquema: d?.esquema ?? none };
    }),
  };
}

// Opções fortes: só quem domina o conceito descarta as erradas. Vale para a aula e para a revisão.
const OPTION_RULES = `- Lacuna e curta NUNCA listam candidatos no enunciado ("é adversidade ou concessão?", "trata-se de X, Y ou Z?"): a escolha fica só nas opções. Se a dúvida real é entre duas coisas, faça certo_errado.
- Cada opção errada é a confusão real daquele conceito (o instituto vizinho, a exceção trocada, o termo que o candidato mistura com a resposta), não só algo da mesma categoria; nenhuma pode ser descartada sem saber o conteúdo.`;

const FORMAT_RULES = (p: TutorInput) => `Formatos (escolha o melhor para cada ponto; não precisa usar todos, mas varie):
- multipla: 4 ou 5 alternativas plausíveis, uma só correta, com "erros" explicando cada errada.
- certo_errado: afirmação para julgar (ótimo para leis, exceções e conceitos)${/certo/i.test(p.format) ? '; é o formato da banca, use bastante' : ''}.
- lacuna: frase com "___" no lugar da palavra-chave; a resposta é uma palavra ou expressão curta e única. O candidato completa escolhendo entre a resposta e os 3 distratores.
- curta: pergunta direta cuja resposta é um termo ou expressão (até 8 palavras); o candidato escolhe entre a resposta e os 3 distratores.
- distratores (lacuna e curta): do mesmo tipo e tamanho da resposta (outro princípio, outro prazo, outro órgão, o instituto vizinho), cada um claramente errado para quem domina o conceito, nunca sinônimo da resposta.
${OPTION_RULES}
- ordenacao: etapas, procedimentos ou sequências; itens na ordem correta (a tela embaralha).
Estilos: conceito, situacao (caso prático), erro (achar o erro numa afirmação que parece certa), comparacao (institutos parecidos), aplicacao (aplicar a regra).
Distratores e afirmações:
- Em multipla, cada alternativa errada representa uma confusão real de quem estuda o tema (instituto vizinho, exceção trocada, prazo ou competência trocados, regra geral aplicada à exceção), nunca algo absurdo. Alternativas com tamanho e estrutura parecidos; a correta não pode ser a mais longa ou a mais detalhada. Nada de "todas as anteriores" ou "nenhuma das anteriores".
- Em certo_errado, equilibre: cerca de metade das afirmações erradas. A afirmação errada erra em UM ponto específico e relevante (termo, exceção, prazo, sujeito), nunca por detalhe de português; evite "sempre", "nunca", "apenas" quando denunciarem a resposta.
- Situações-problema com personagens, órgãos e fatos concretos, que exijam aplicar a regra (não basta reconhecer a definição).`;

const QUESTION_RULES = (p: TutorInput) => `Regras de qualidade:
- Uma única resposta correta, sem ambiguidade; o enunciado não entrega a resposta.
- Perguntas sobre o mesmo conceito precisam ter formulações realmente diferentes (outro ângulo, outro caso), nunca a mesma frase trocando palavras.
- relembrar: o resumo da regra por trás da pergunta, em 2 ou 3 frases, como o professor relembraria no quadro: concreto, com o nome técnico e o que ele faz ("O Pincel de Formatação copia só a formatação, não o texto: um clique aplica uma vez; dois cliques deixam a ferramenta presa para várias aplicações."). Nada de frase vaga ("determinadas ferramentas", "teclas específicas", "há opções"): quem pede quer reaprender a regra (acerto depois de relembrar não conta como domínio, então a regra pode levar à resposta). Só não faz o trabalho por ele: não aplica a regra ao caso do enunciado, não aponta alternativa nem diz se a afirmação é certa ou errada.
- explicacao começa pelo porquê do gabarito e termina com a confusão que a pergunta testou, em até 4 frases. explicacao e erros nunca citam letras de alternativas ("a alternativa D"): as alternativas são embaralhadas antes de chegar ao candidato; cite o conteúdo da opção.
- lacuna e curta: aceitas traz as variações corretas (sinônimo, sigla, com ou sem artigo).
${SOURCE_RULES(p)}
- Sem markdown e sem letras ("A)") no início das alternativas.
- ${MARK_RULE}`;

type OutlineLike = { titulo?: string; conceitos: Pick<TutorConcept, 'id' | 'nome' | 'essencial' | 'base'>[] };
const outlineText = (o: OutlineLike) => o.conceitos.map((c) => `${c.id} — ${c.nome}: ${c.essencial}${c.base ? ` [${c.base}]` : ''}`).join('\n');

// Perguntas da aula em três partes, pedidas em paralelo: a primeira (diagnóstico e construção) já permite começar; o
// reforço só aparece para quem erra a construção, então pode chegar depois.
export type TutorPart = 'construcao' | 'reforco' | 'pratica';
const CONSTRUCAO = (n: number) => `- construcao: 1 pergunta por conceito (${n} no total, ids k1…), na ordem do roteiro, introdutória e progressiva. Com andaime: o enunciado traz um contexto curto (um caso ou uma premissa) que permite raciocinar até a resposta a partir da explicação do conceito e dos anteriores; cobre a ideia central, não detalhes. Prefira certo_errado ou multipla.`;
export function tutorQuestionsPrompt(p: TutorInput, outline: OutlineLike, part: TutorPart) {
  const n = outline.conceitos.length;
  const plan = part === 'construcao'
    ? `Monte agora SÓ estas perguntas (ids d1…, k1…):
- diagnostico: 3 perguntas (ids d1, d2, d3) sobre os fundamentos dos conceitos mais básicos, para descobrir o que o candidato já sabe. Fechadas (certo_errado ou multipla).
${CONSTRUCAO(n)}`
    : part === 'reforco'
    ? `As perguntas de construção da aula são assim:
${CONSTRUCAO(n)}
Monte agora SÓ as de reforço (ids r1…):
- reforco: 1 pergunta por conceito (${n} no total, ids r1…, conceito = o id do conceito), para quem errou a de construção: outro ângulo (outro caso ou o inverso da regra), um pouco mais simples e também com andaime.`
    : `Monte agora SÓ estas perguntas (ids a1…, x1…, f1…, z1…):
- aplicacao: 3 ou 4 perguntas (ids a1…) que exijam interpretar, comparar conceitos, aplicar regras e analisar situações práticas, no estilo da ${p.banca || 'banca'}.
- fixacao: 1 pergunta por conceito (${n} no total, ids f1…), com formulação diferente das anteriores, para recuperar da memória sem pista: pelo menos metade em curta ou lacuna; o resto em certo_errado.
- desafio: 3 perguntas DIFÍCEIS (ids x1, x2, x3), para o candidato que acertou quase tudo até aqui; só ele as vê. Nível das questões mais difíceis da ${p.banca || 'banca'}: (1) a exceção ou o detalhe que a banca usa como pegadinha, numa situação em que a regra geral parece se aplicar; (2) um caso que exija combinar dois conceitos para chegar à resposta (conceito = o principal); (3) multipla com distratores muito plausíveis, cada um sendo a resposta certa de um caso vizinho. Nada de definição, nada que se resolva só reconhecendo um termo.
- final: 4 a 6 perguntas (ids z1…) cobrindo os conceitos mais importantes, sem pistas, no nível e no estilo da prova da ${p.banca || 'banca'}: pelo menos metade em situação-problema ou comparação de conceitos, nenhuma de definição pura, distratores que confundam quem estudou pela metade. Não repita o ângulo das perguntas de desafio.
- exemplo: um exemplo resolvido, mostrado antes da aplicação. Escolha o conceito mais cobrado em casos práticos, monte um caso concreto e resolva em 3 a 5 passos. As perguntas dos passos são genéricas e formam um roteiro que o candidato reaproveita nas perguntas de aplicação; o caso não pode ser igual a nenhuma delas.`;
  return `Você é professor especialista em concursos públicos brasileiros e está ensinando o tema por meio de perguntas.
${context(p)}
Roteiro da aula (conceitos na ordem de ensino):
${outlineText(outline)}
${plan}
${FORMAT_RULES(p)}
${QUESTION_RULES(p)}`.replace(/\n{2,}/g, '\n');
}

const questionText = (q: TutorQuestion) => [
  `[${q.id}] (${q.formato}) ${q.enunciado}`,
  ...(q.formato === 'multipla' ? q.alternativas.map((a, i) => `${LETTERS[i]}) ${a}`) : q.formato === 'ordenacao' ? [`Ordem correta: ${q.alternativas.join(' → ')}`] : []),
  q.formato === 'ordenacao' ? '' : `Gabarito: ${q.gabarito}${q.aceitas.length ? ` (também: ${q.aceitas.join('; ')})` : ''}`,
  ...(q.distratores?.length ? [`Opções erradas: ${q.distratores.join('; ')}`] : []),
  `Explicação: ${q.explicacao}`,
  q.relembrar ? `Relembrar: ${q.relembrar}` : '',
].filter(Boolean).join('\n');

// Segunda leitura, como revisor de banca: reprova o que não deveria chegar ao estudante.
const exampleText = (e: WorkedExample) => [`[ex] (exemplo resolvido) ${e.caso}`, ...e.passos.map((s, i) => `Passo ${i + 1}: ${s.pergunta} → ${s.resposta}`), `Conclusão: ${e.conclusao}`].join('\n');

export function tutorVerifyPrompt(p: TutorInput, questions: TutorQuestion[], example?: WorkedExample | null) {
  return `Você é revisor técnico de uma banca de concursos. Confira cada pergunta didática abaixo antes de ela chegar ao candidato.
${context(p)}
Reprove (aprovada: false) a pergunta que tiver QUALQUER destes problemas:
- gabarito errado, discutível ou desatualizado; mais de uma alternativa defensável; lacuna ou resposta curta com outra resposta correta que não esteja entre as aceitas;
- opção errada (distrator) que também esteja correta ou seja sinônimo da resposta;
- opção errada que se descarta sem saber o conteúdo (de outra categoria, absurda, ou fora das possibilidades que o enunciado aponta);
- lacuna ou resposta curta cujo enunciado lista os candidatos ("é X ou Y?"), o que reduz a escolha a elas;
- afirmação de certo/errado que dependa de interpretação, ou cujo erro seja só de português;
- contradição com os trechos de lei fornecidos, ou cita artigo, lei, súmula ou jurisprudência que não está nos trechos;
- enunciado ambíguo, confuso ou que entrega a resposta; explicação que não sustenta o gabarito;
- fora do tema da sessão.
${example ? '- no exemplo resolvido (id "ex"): passo com regra errada, conclusão que não decorre dos passos, ou citação fora dos trechos;\n' : ''}Aprove o que estiver correto, mesmo que simples. motivo: uma frase (vazio se aprovada).
relembrar_ruim: true quando o "Relembrar" traz regra errada ou que contradiz o gabarito, ou aponta a resposta explicitamente (cita a alternativa, diz que a afirmação é certa ou errada, ou aplica a regra ao caso do enunciado até a conclusão). Uma regra correta que ajuda a chegar à resposta é o objetivo dele: false. Isso não reprova a pergunta. No exemplo resolvido, false.
Perguntas:
${questions.map(questionText).join('\n\n')}${example ? `\n\n${exampleText(example)}` : ''}`.replace(/\n{2,}/g, '\n');
}

export function tutorGradePrompt(p: { subject: string; enunciado: string; gabarito: string; aceitas: string[]; explicacao: string; resposta: string }) {
  return `Você corrige uma resposta escrita de um candidato de concurso em uma atividade de estudo.
Matéria: ${p.subject}
Pergunta: ${p.enunciado}
Resposta esperada: ${p.gabarito}${p.aceitas.length ? ` (também aceitas: ${p.aceitas.join('; ')})` : ''}
Explicação: ${p.explicacao}
Resposta do candidato: ${p.resposta.slice(0, 600)}
Considere correta se tiver o mesmo sentido da resposta esperada, mesmo com outras palavras ou pequenos erros de grafia. Errada se faltar a ideia principal, se trocar o conceito ou se for vaga demais. Sem markdown.`;
}

// Para cada conceito, as questões reais (já no banco do app) cuja resolução depende diretamente dele.
export const PICKS_PER_CONCEPT = 3;
export function tutorPickPrompt(concepts: { id: string; nome: string; essencial: string }[], questions: { id: string; text: string }[]) {
  return `Você é professor de concursos. O candidato terminou uma aula e precisa treinar, com questões reais de prova, os conceitos abaixo.
Conceitos (id — nome: ideia central):
${concepts.map((c) => `${c.id} — ${c.nome}: ${c.essencial}`).join('\n')}
Questões reais disponíveis (id: enunciado e alternativas, resumidos):
${questions.map((q) => `[${q.id}] ${q.text}`).join('\n')}
Para cada conceito, escolha até ${PICKS_PER_CONCEPT} questões cuja resolução dependa DIRETAMENTE dele (o candidato precisa aplicar ou reconhecer esse conceito para acertar), da mais direta para a menos. Uma questão pode servir a um só conceito. Conceito sem questão adequada fica com a lista vazia: é melhor nenhuma do que uma questão que só passa perto do assunto. Use só os ids fornecidos.`;
}

// Revisão espaçada: uma pergunta nova por conceito vencido, diferente das que o estudante já viu.
export interface ReviewConcept { id: string; nome: string; essencial: string; base: string; subject: string; banca: string; recent: string[]; level: string }
export function tutorReviewPrompt(concepts: ReviewConcept[], law: TutorSource[]) {
  return `Você é professor especialista em concursos públicos brasileiros. O candidato estudou os conceitos abaixo e agora faz a revisão espaçada: uma pergunta NOVA por conceito, para ele recuperar da memória.
${law.length ? `Trechos oficiais da lei (lei seca vigente, única fonte legal permitida):\n${law.map((l) => `[${l.ref}] ${l.text}`).join('\n\n')}` : ''}
Conceitos (id — matéria — nome: ideia central [base]; perguntas já vistas, para NÃO repetir):
${concepts.map((c) => `${c.id} — ${c.subject}${c.banca ? ` (banca ${c.banca})` : ''} — ${c.nome}: ${c.essencial}${c.base ? ` [${c.base}]` : ''}${c.level === 'atencao' ? ' (o candidato tem dificuldade aqui: cobre o ponto central)' : ''}${c.recent.length ? `\n   já vistas: ${c.recent.slice(-5).map((r) => `"${r.slice(0, 160)}"`).join(' | ')}` : ''}`).join('\n')}
Monte exatamente uma pergunta por conceito (id da pergunta = "v" + número; conceito = id do conceito; etapa "revisao"), com formulação e ângulo diferentes das já vistas (outro caso, o inverso da regra, a exceção). Varie os formatos entre os conceitos e prefira os que exigem lembrar (curta, lacuna, certo_errado). Distratores de multipla representam confusões reais; afirmação errada de certo_errado erra em um ponto só e relevante.
Formatos: multipla (4 ou 5 alternativas, "erros" por alternativa), certo_errado (gabarito C ou E), lacuna (frase com "___"), curta (resposta de até 8 palavras), ordenacao (itens na ordem correta). Lacuna e curta trazem 3 distratores (respostas erradas plausíveis, do mesmo tipo e tamanho).
${OPTION_RULES}
Regras: uma única resposta correta; a pergunta não entrega a resposta; relembrar resume em 2 ou 3 frases concretas a regra cobrada, sem resolver a pergunta; explicacao em até 4 frases, sem citar letras de alternativas (elas são embaralhadas). ${law.length ? 'Cite artigos SOMENTE dos trechos fornecidos.' : 'Não cite números de artigos.'} Não cite jurisprudência nem doutrina; não invente leis, prazos ou números. Sem markdown. ${MARK_RULE}`.replace(/\n{2,}/g, '\n');
}

// ---------- Verificações sem IA ----------

const words = (s: string) => new Set(s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));
const similarity = (a: string, b: string) => {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
};
const NEAR_DUPLICATE = 0.75;

// Estrutura da pergunta: formato coerente com alternativas e gabarito, conceito existente, texto preenchido.
export function structureProblem(q: TutorQuestion, conceptIds: Set<string>): string | null {
  if (!q.enunciado.trim() || !q.explicacao.trim()) return 'sem enunciado ou explicação';
  if (!conceptIds.has(q.conceito)) return 'conceito desconhecido';
  const alts = q.alternativas.map((a) => a.trim());
  if (q.formato === 'multipla') {
    const i = LETTERS.indexOf(q.gabarito.trim().toUpperCase());
    if (alts.length < 3 || alts.length > 6 || i < 0 || i >= alts.length) return 'alternativas ou gabarito inválidos';
    if (new Set(alts.map((a) => a.toLowerCase())).size !== alts.length || alts.some((a) => !a)) return 'alternativas repetidas';
  } else if (q.formato === 'certo_errado') {
    if (!/^[CE]$/i.test(q.gabarito.trim())) return 'gabarito de certo/errado inválido';
  } else if (q.formato === 'ordenacao') {
    if (alts.length < 3 || alts.length > 7 || new Set(alts).size !== alts.length) return 'itens de ordenação inválidos';
  } else {
    if (!q.gabarito.trim() || q.gabarito.length > 120) return 'resposta esperada inválida';
    if (q.formato === 'lacuna' && !/_{3,}/.test(q.enunciado)) return 'lacuna sem espaço';
  }
  return null;
}

// Lacuna ou curta cujo enunciado já traz duas ou mais das opções ("é adversidade ou concessão?"): a escolha fica
// reduzida a elas e as demais se descartam sem saber nada. A resposta certa conta uma vez, com as variações aceitas.
const plain = (s: string) => ` ${normalizeAnswer(s)} `;
export function listsOptions(q: Pick<TutorQuestion, 'formato' | 'enunciado' | 'gabarito' | 'aceitas' | 'distratores'>) {
  if (q.formato !== 'lacuna' && q.formato !== 'curta') return false;
  const text = plain(q.enunciado);
  const has = (o: string) => { const w = normalizeAnswer(o); return w.length >= 3 && text.includes(` ${w} `); };
  const right = [q.gabarito, ...q.aceitas].some(has) ? 1 : 0;
  return right + (q.distratores ?? []).filter(has).length >= 2;
}

// Alternativas em ordem embaralhada (sempre a mesma para a mesma pergunta): a IA tende a pôr o gabarito em B ou C.
// "erros" acompanha cada alternativa.
export function shuffleOptions(q: Pick<TutorQuestion, 'id' | 'enunciado' | 'alternativas' | 'gabarito' | 'erros'>) {
  let h = 2166136261;
  for (const ch of q.enunciado + q.id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const idx = q.alternativas.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
    const j = h % (i + 1);
    [idx[i], idx[j]] = [idx[j]!, idx[i]!];
  }
  const right = LETTERS.indexOf(q.gabarito);
  return { alternativas: idx.map((i) => q.alternativas[i]!), erros: idx.map((i) => q.erros[i] ?? ''), gabarito: LETTERS[idx.indexOf(right)]! };
}

// Prepara as perguntas para a tela: corrige o que é só forma (letra no início das alternativas, gabarito em minúscula,
// "erros" no tamanho certo) e descarta as que têm problema de estrutura, citam artigo fora das fontes ou repetem outra.
export function cleanQuestions(questions: TutorQuestion[], o: { concepts: Pick<TutorConcept, 'id'>[]; provided: ProvidedArticle[]; subject: string; extra?: LawEntry[]; existing?: TutorQuestion[]; idPrefix?: string; shuffle?: boolean }) {
  const ids = new Set(o.concepts.map((c) => c.id));
  const kept: TutorQuestion[] = [], dropped: { id: string; motivo: string }[] = [];
  const seen = [...(o.existing ?? [])];
  for (const raw of questions) {
    const q: TutorQuestion = {
      ...raw,
      id: `${o.idPrefix ?? ''}${raw.id}`.slice(0, 40),
      alternativas: raw.alternativas.map((a) => a.replace(/^\s*[A-Fa-f][).]\s+/, '').trim()),
      gabarito: raw.formato === 'multipla' || raw.formato === 'certo_errado' ? raw.gabarito.trim().toUpperCase().charAt(0) : raw.formato === 'ordenacao' ? '' : raw.gabarito.trim(),
      aceitas: raw.formato === 'lacuna' || raw.formato === 'curta' ? raw.aceitas.filter((a) => a.trim()) : [],
      distratores: raw.formato === 'lacuna' || raw.formato === 'curta' ? (raw.distratores ?? []).map((d) => d.trim()).filter((d) => d && !matchesText(d, raw)).slice(0, 4) : [],
      erros: raw.formato === 'multipla' ? raw.alternativas.map((_, i) => raw.erros[i] ?? '') : [],
    };
    // Comando que fala em termo "destacado" sem nada marcado não tem como ser respondido.
    const problem = structureProblem(q, ids) ?? (missingMark(q.enunciado) ? 'destaque sem marcação' : null) ?? (listsOptions(q) ? 'enunciado lista as opções' : null);
    if (problem) { dropped.push({ id: q.id, motivo: problem }); continue; }
    if (q.formato === 'multipla' && o.shuffle !== false) Object.assign(q, shuffleOptions(q));
    const text = [q.enunciado, ...q.alternativas, q.gabarito, q.dica ?? '', q.relembrar ?? '', q.explicacao, ...q.erros].join('\n');
    const bad = unverifiedLawRefs(text, o.provided, o.subject, o.extra ?? []);
    if (bad.length) { dropped.push({ id: q.id, motivo: `cita ${bad.slice(0, 2).join(', ')} fora das fontes` }); continue; }
    if (seen.some((s) => s.id === q.id || similarity(s.enunciado, q.enunciado) >= NEAR_DUPLICATE)) { dropped.push({ id: q.id, motivo: 'repetida' }); continue; }
    seen.push(q);
    kept.push(q);
  }
  return { kept, dropped };
}

// Esquema completo e no formato do tipo; senão, o conceito fica sem ele. Linhas da comparação acertadas ao número de
// colunas (célula faltando vira vazia; sobrando, sai).
type RawScheme = { tipo: string; titulo: string; colunas: string[]; linhas: string[][]; itens: string[] };
export function cleanScheme(e: RawScheme | null | undefined): ConceptScheme | null {
  if (!e) return null;
  const t = (x: unknown) => String(x ?? '').trim();
  const titulo = t(e.titulo);
  if (e.tipo === 'comparacao') {
    const colunas = (e.colunas ?? []).map(t);
    if (colunas.length < 3 || colunas.length > 4 || colunas.slice(1).some((c) => !c)) return null;
    const linhas = (e.linhas ?? []).map((l) => colunas.map((_, i) => t(l[i]))).filter((l) => l[0] && l.slice(1).some(Boolean)).slice(0, 6);
    return linhas.length >= 2 ? { tipo: 'comparacao', titulo, colunas, linhas, itens: [] } : null;
  }
  if (e.tipo === 'passos') {
    const itens = (e.itens ?? []).map(t).filter(Boolean).slice(0, 7);
    return itens.length >= 3 ? { tipo: 'passos', titulo, colunas: [], linhas: [], itens } : null;
  }
  return null;
}
const schemeText = (e: ConceptScheme | null) => (e ? [e.titulo, ...e.colunas, ...e.linhas.flat(), ...e.itens].join('\n') : '');

// Conceito citando artigo fora das fontes perde só a base (a explicação continua útil); mnemônico ou esquema que cite
// artigo fora das fontes saem.
type RawConcept = Omit<TutorConcept, 'esquema'> & { esquema?: RawScheme | ConceptScheme | null };
export function cleanConcepts(concepts: RawConcept[], o: { provided: ProvidedArticle[]; subject: string; extra?: LawEntry[] }): TutorConcept[] {
  const seen = new Set<string>();
  const bad = (text: string) => unverifiedLawRefs(text, o.provided, o.subject, o.extra ?? []).length > 0;
  return concepts.filter((c) => c.id && c.nome.trim() && !seen.has(c.id) && seen.add(c.id)).map((c) => {
    const esquema = cleanScheme(c.esquema), mnemonico = (c.mnemonico ?? '').trim();
    const out: TutorConcept = { ...c, mnemonico: mnemonico && !bad(mnemonico) ? mnemonico : '', esquema: esquema && !bad(schemeText(esquema)) ? esquema : null };
    return bad([c.essencial, c.explicacao, c.outro_jeito, c.base].join('\n')) ? { ...out, base: '' } : out;
  });
}

// Exemplo resolvido completo, de um conceito da aula e sem citação fora das fontes; senão, a aula segue sem ele.
export function cleanExample(e: WorkedExample | null | undefined, o: { concepts: Pick<TutorConcept, 'id'>[]; provided: ProvidedArticle[]; subject: string; extra?: LawEntry[] }): WorkedExample | null {
  if (!e) return null;
  const passos = e.passos.filter((s) => s.pergunta.trim() && s.resposta.trim()).slice(0, 6);
  if (!e.caso.trim() || !e.conclusao.trim() || passos.length < 2) return null;
  const text = [e.caso, ...passos.flatMap((s) => [s.pergunta, s.resposta]), e.conclusao].join('\n');
  if (missingMark(e.caso) || unverifiedLawRefs(text, o.provided, o.subject, o.extra ?? []).length) return null;
  const conceito = o.concepts.some((c) => c.id === e.conceito) ? e.conceito : o.concepts[0]?.id ?? '';
  return { conceito, caso: e.caso.trim(), passos, conclusao: e.conclusao.trim() };
}

// Pergunta reprovada pelo revisor sai; avaliação ausente conta como aprovada (o revisor pode pular uma).
export const applyVerdicts = (qs: TutorQuestion[], v: TutorVerdicts | null) => {
  if (!v) return qs;
  const rejected = new Set(v.avaliacoes.filter((a) => !a.aprovada).map((a) => a.id));
  // Resumo errado ou que aponta a resposta sai; a pergunta fica (sem o botão de relembrar).
  const gives = new Set(v.avaliacoes.filter((a) => a.relembrar_ruim).map((a) => a.id));
  return qs.filter((q) => !rejected.has(q.id)).map((q) => (gives.has(q.id) && q.relembrar ? { ...q, relembrar: '' } : q));
};

// Aula mínima: sem diagnóstico ou sem construção suficiente, a aula não ensina; melhor falhar e tentar de novo.
export function lessonUsable(l: Pick<TutorLesson, 'conceitos' | 'questoes'>) {
  const k = l.questoes.filter((q) => q.etapa === 'construcao').length;
  return l.conceitos.length >= 2 && k >= Math.min(2, l.conceitos.length);
}

// Chave do cache: mesmo tema, mesmas fontes, mesma banca e versão do prompt servem a qualquer estudante.
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
export function tutorCacheKey(p: Pick<TutorInput, 'banca' | 'subject' | 'title' | 'topics' | 'law'>) {
  const s = JSON.stringify([TUTOR_PROMPT_VERSION, norm(p.banca), norm(p.subject), norm(p.title.replace(/\([^)]*\)/g, ' ')), [...new Set(p.topics.map(norm))].sort(), p.law.map((l) => l.ref + '|' + l.text.length).sort()]);
  let h1 = 0x811c9dc5, h2 = 0;
  for (let i = 0; i < s.length; i++) { h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619) >>> 0; h2 = (h2 * 31 + s.charCodeAt(i)) >>> 0; }
  return `t${h1.toString(16)}${h2.toString(16)}`;
}
