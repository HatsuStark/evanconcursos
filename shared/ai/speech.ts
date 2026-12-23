// Texto da apostila preparado para leitura em voz alta: siglas e abreviações por extenso, em trechos curtos
// (alguns navegadores interrompem falas longas). Cada seção corresponde a um bloco da tela (key).
import { missingMark } from './marks.ts';
import { shownCases, type GuideCase } from './guide-cases.ts';

export interface SpeechSection { key: string; title: string; chunks: string[] }

// Trecho que não é falado: o leitor fica em silêncio por PAUSE_MS, para o aluno pensar antes de ouvir a resposta.
export const PAUSE = '[[pausa]]', PAUSE_MS = 3000;

// Campos da versão guide-v4 (objetivos, quadros, memorizar, questoes) são opcionais: apostilas antigas não os têm.
interface SpeakableGuide {
  titulo: string; introducao: string; objetivos?: string[]; perfil_banca?: { banca?: string } | null;
  secoes: { titulo: string; texto: string; exemplos: string[]; casos?: GuideCase[]; como_banca_cobra?: string }[];
  quadros?: { titulo: string; colunas: string[]; linhas: string[][] }[];
  legislacao: { ref: string; comentario: string }[];
  memorizar?: string[]; mnemonicos?: { alvo: string; mnemonico: string; explicacao: string }[]; gatilhos?: { pista: string; resposta: string }[];
  esquema?: { topico: string; itens: string[] }[]; pontos_banca: string[]; pegadinhas: string[]; resumo: string[];
  questoes?: { enunciado: string; alternativas: string[]; gabarito: string; comentario: string }[];
  perguntas: { pergunta: string; resposta: string }[];
}

// Incisos em romano por extenso: "incisos XVII a XX" e "art. 5º, XI" → "incisos 17 a 20", "artigo 5º, inciso 11".
const romans = (list: string) => list.replace(/\b[IVXLC]+\b/g, (r) => String(romanToInt(r)));
const SPOKEN: [RegExp, string | ((...m: string[]) => string)][] = [
  [/[*`#]+/g, ''],
  [/\barts\.\s*/gi, 'artigos '], [/\bart\.\s*/gi, 'artigo '],
  [/§§\s*/g, 'parágrafos '], [/§\s*/g, 'parágrafo '],
  [/\bincs?\.\s*/gi, 'inciso '], [/\bal\.\s*/gi, 'alínea '], [/\bn[º°.]\s*(?=\d)/gi, 'número '],
  [/\bc\/c\b/gi, 'combinado com'],
  [/\bCF(?:\/88)?\b/g, 'Constituição Federal'], [/\bCPP\b/g, 'Código de Processo Penal'], [/\bCPC\b/g, 'Código de Processo Civil'],
  [/\bCP\b/g, 'Código Penal'], [/\bCC\b/g, 'Código Civil'], [/\bCDC\b/g, 'Código de Defesa do Consumidor'],
  // "RG 280/STF", "Súmula 17/STJ": "280 do STF". Colchetes de citação e setas de menu ("Layout > Quebras") não são lidos.
  [/\bRG\s+(?=\d)/g, 'Tema '], [/\bRG\b/g, 'Repercussão Geral'],
  [/\b(incisos?)\s+([IVXLC]+(?:\s*(?:,|e|a)\s*[IVXLC]+)*)\b/g, (_m, w, l) => `${w} ${romans(l!)}`],
  [/\b(artigos? \d+[º°]?(?:-[A-Z])?),\s*([IVXLC]+)\b(?!\s*[-–])/g, (_m, a, r) => `${a}, inciso ${romanToInt(r!)}`], [/(\d)\s*\/\s*(STF|STJ|TST|TSE|TCU)\b/g, '$1 do $2'],
  [/[[\]]/g, ''], [/\s+\+\s+|(?<=[A-Za-z])\+(?=[A-Z])/g, ' mais '], [/\s+>\s+/g, ', '],
  [/\s+/g, ' '],
];
export const spoken = (t: string) => SPOKEN.reduce((s, [re, to]) => s.replace(re, to as string), t).trim();

const MAX_CHUNK = 220;
// Corta em frases e junta as curtas; frase longa demais é cortada nas vírgulas e, em último caso, nos espaços.
export function speechChunks(t: string): string[] {
  const parts = spoken(t).split(/(?<=[.!?;:])\s+/).flatMap((s) => {
    if (s.length <= MAX_CHUNK) return [s];
    const out: string[] = [];
    let rest = s;
    while (rest.length > MAX_CHUNK) {
      const head = rest.slice(0, MAX_CHUNK);
      const comma = head.lastIndexOf(', '), space = head.lastIndexOf(' ');
      const cut = comma > 0 ? comma + 1 : space > 0 ? space : MAX_CHUNK;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    return [...out, rest];
  });
  const chunks: string[] = [];
  for (const p of parts.filter(Boolean)) {
    const last = chunks[chunks.length - 1];
    if (last !== undefined && last.length + p.length + 1 <= MAX_CHUNK) chunks[chunks.length - 1] = `${last} ${p}`;
    else chunks.push(p);
  }
  return chunks;
}

// Partes de uma seção para as vozes de IA: áudios de cerca de 1 minuto, gerados e pagos só quando ouvidos.
const MAX_PART = 1000;
export function speechParts(s: SpeechSection): string[] {
  const parts: string[] = [];
  for (const c of s.chunks) {
    const last = parts[parts.length - 1];
    if (last !== undefined && c !== PAUSE && last !== PAUSE && last.length + c.length + 1 <= MAX_PART) parts[parts.length - 1] = `${last} ${c}`;
    else parts.push(c);
  }
  return parts;
}

// Vozes de IA fixas: cada voz a mais multiplica o custo, porque cada texto tem um áudio por voz.
// Mudar um estilo pede nova TTS_PROMPT_VERSION (os áudios antigos deixam de ser reaproveitados).
export const TTS_PROMPT_VERSION = 'tts-v1';
export const AI_VOICES = [
  { id: 'professor', label: 'Professor', voice: 'Charon', style: 'Em português do Brasil, como um professor experiente explicando com clareza e ritmo tranquilo.' },
  { id: 'calma', label: 'Calma', voice: 'Achernar', style: 'Em português do Brasil, voz calma e suave, ritmo pausado, como numa leitura relaxante.' },
  { id: 'animada', label: 'Animada', voice: 'Puck', style: 'Em português do Brasil, com energia e entusiasmo, como um professor animado de cursinho.' },
  { id: 'locutora', label: 'Locutora', voice: 'Kore', style: 'Em português do Brasil, voz firme e direta, como uma locutora de rádio.' },
] as const;
export const aiVoiceById = (id: string) => AI_VOICES.find((v) => v.id === id);

// Lei seca em voz alta: cada artigo é uma seção (key = id do artigo). Inciso e alínea por extenso, notas de alteração
// "(Redação dada pela Lei...)" fora, e o capítulo anunciado quando muda.
interface SpeakableArticle { id: string; label: string; heading: string; text: string; revoked: boolean }
const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
export function romanToInt(r: string): number {
  let n = 0;
  for (let i = 0; i < r.length; i++) {
    const v = ROMAN[r[i]!] ?? 0, next = ROMAN[r[i + 1] ?? ''] ?? 0;
    n += v < next ? -v : v;
  }
  return n;
}
const ALTERATION = /\s*\((?:Reda[çc][ãa]o dada|Inclu[íi]d[oa]|Acrescid[oa]|Renumerad[oa]|Revogad[oa]|Vide|Vig[êe]ncia|Regulamento|Promulga[çc][ãa]o)[^)]*\)/gi;
export function lawLineSpoken(line: string): string {
  const t = line.replace(ALTERATION, '').trim()
    .replace(/^([IVXLC]+)\s*[-–—]\s*/, (_, r: string) => `Inciso ${romanToInt(r)}: `)
    .replace(/^([a-z])\)\s*/, (_, l: string) => `Alínea ${l}: `);
  return !t || /[.!?;:]$/.test(t) ? t : `${t}.`;
}
export function lawSpeech(articles: SpeakableArticle[]): SpeechSection[] {
  return articles.map((a, i) => {
    const title = `Art. ${a.label}`;
    const head = a.heading.split(' › ').pop()?.trim() ?? '';
    const intro = head && (i === 0 || articles[i - 1]!.heading !== a.heading) ? [lawLineSpoken(head)] : [];
    const lines = a.revoked ? [`${title}: revogado.`] : a.text.split('\n').map(lawLineSpoken);
    return { key: a.id, title, chunks: [...intro, ...lines].filter(Boolean).flatMap(speechChunks) };
  });
}

// A apostila como aula falada. Na tela ela tem tabelas, alternativas e cartões; em voz alta isso vira frase corrida:
// quadro lido linha a linha com o nome de cada coluna, questão sem as alternativas (pergunta, pausa para pensar e a
// resposta certa), casos no ponto do texto em que aparecem na tela, e o comentário sem as frases sobre as erradas.
const sentence = (t: string) => { const s = t.trim(); return !s || /[.!?:;…]$/.test(s) ? s : `${s}.`; };
const lowerFirst = (t: string) => (/^[A-ZÀ-Ú][a-zà-ú]/.test(t) ? t[0]!.toLowerCase() + t.slice(1) : t);
const joinSpoken = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join('; ')} e ${items[items.length - 1]}`);
const paragraphsOf = (t: string) => t.split(/\n\s*\n|\n/).map((p) => p.trim()).filter(Boolean);

// "assinale a alternativa correta" no fim do enunciado vira pergunta; "assinale a alternativa que…" vira "qual resposta…".
const ASK_END = /[,;:]?\s*(?:assinale|marque|indique)\s+as?\s+(?:alternativas?|op[çc](?:ão|ões)|afirmativas?|assertivas?)\s+(?:corretas?|incorretas?|erradas?|verdadeiras?|falsas?)\b[^.?]*[.?]?\s*$/i;
const ASK_WHICH = /\b(?:assinale|marque|indique)\s+a\s+(?:alternativa|op[çc]ão|afirmativa|assertiva)\s+que\b/i;
const NEGATIVE = /\b(?:incorret[ao]s?|errad[ao]s?|fals[ao]s?|exceto|salvo)\b|\bNÃO\b/;
// Letras citadas como alternativa: "alternativa B", "letra C", "A D exige…", "As C e E erram…".
const LETTER_REFS = [/\b(?:alternativas?|letras?|op[çc](?:ão|ões))\s+([A-E](?:\s*(?:,|e)\s*[A-E])*)\b/g, /(?:^|[\s,;])(?:[AaÀà]s?|[Jj]á\s+a)\s+([A-E](?:\s*(?:,|e)\s*[A-E])*)\s+(?=[a-zà-ú])/g];

function askAloud(enunciado: string): { ask: string; negative: boolean } {
  let e = enunciado.replace(/\*\*/g, '').trim();
  const negative = NEGATIVE.test(e);
  const end = e.match(ASK_END);
  if (end) {
    const head = e.slice(0, end.index).trim();
    const tail = negative ? 'qual afirmação está errada?' : 'o que está certo?';
    e = head ? `${head}, ${tail}` : tail[0]!.toUpperCase() + tail.slice(1);
  } else if (ASK_WHICH.test(e)) {
    e = e.replace(ASK_WHICH, (_m, off: number) => (off === 0 ? 'Qual resposta' : 'qual resposta')).replace(/[.:]?\s*$/, '?');
  } else if (!/[.!?:]$/.test(e)) e = `${e}…`;   // enunciado que a resposta completa: "a entrada forçada é…"
  return { ask: e, negative };
}

// Comentário sem as frases sobre as alternativas erradas; a da certa vira "a resposta certa".
export function commentAloud(comment: string, letter?: string): string {
  // Frase termina em ponto seguido de maiúscula, fora de abreviação ("art. 197", "inc. II").
  const sentences = comment.trim().split(/(?<!\b(?:[Aa]rts?|[Ii]ncs?|al|[Nn]|p|ss)\.)(?<=[.!?])\s+(?=[A-ZÀ-Ú])/);
  // Sem alternativas no áudio, frase que ainda fala delas ("Por isso a alternativa certa…") fica de fora.
  const noAlternatives = (s: string) => !/\balternativas?\b/i.test(s);
  if (!letter) return sentences.filter(noAlternatives).join(' ');
  return sentences.filter((s) => {
    if (/^(?:Os|As)\s+(?:outr[oa]s|demais)\b/.test(s)) return false;
    const cited = LETTER_REFS.flatMap((re) => [...s.matchAll(re)].flatMap((m) => m[1]!.match(/[A-E]/g) ?? []));
    return cited.every((l) => l === letter);
  }).map((s) => s
    .replace(new RegExp(`\\b(?:[Aa]\\s+)?(?:alternativa|letra|op[çc]ão)\\s+${letter}\\b`, 'g'), (m, off: number) => (off === 0 ? 'A resposta certa' : 'a resposta certa'))
    .replace(new RegExp(`^A\\s+${letter}\\s+(?=[a-zà-ú])`), 'A resposta certa '))
    .filter(noAlternatives).join(' ').trim();
}

// Pergunta, pausa, resposta e explicação. `letter`: letra do gabarito, para tirar do comentário as outras.
function examAloud(enunciado: string, answer: string, comment: string, letter?: string): string[] {
  const { ask, negative } = askAloud(enunciado);
  return [ask, PAUSE, negative && letter ? `A errada é esta: ${sentence(answer)}` : `Resposta: ${sentence(answer)}`, commentAloud(comment, letter)];
}

const CASE_INTRO: Record<GuideCase['tipo'], string> = { na_pratica: 'Vamos a um caso.', parece_mas_nao: 'Agora, um caso que parece, mas não é.', questao: 'Agora, como a banca cobraria.' };
const caseAloud = (c: GuideCase) => [CASE_INTRO[c.tipo], ...examAloud(c.enunciado, c.opcoes[c.correta] ?? '', c.explicacao)];

type Question = NonNullable<SpeakableGuide['questoes']>[number];
function questionAloud(q: Question, n: number): string[] {
  if (!q.alternativas.length) {
    const right = q.gabarito === 'C' ? 'Certo' : q.gabarito === 'E' ? 'Errado' : '';
    return right ? [`Questão ${n}. Certo ou errado? ${sentence(q.enunciado.replace(/\*\*/g, ''))}`, PAUSE, `${right}.`, q.comentario] : [];
  }
  const i = q.gabarito.trim().toUpperCase().charCodeAt(0) - 65, answer = q.alternativas[i];
  if (!answer) return [];
  const [ask, ...rest] = examAloud(q.enunciado, answer, q.comentario, q.gabarito.trim().toUpperCase());
  return [`Questão ${n}. ${ask}`, ...rest];
}

const COUNT_F = ['', 'uma', 'duas', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez'];
const count = (n: number) => COUNT_F[n] ?? String(n);

export function guideSpeech(g: SpeakableGuide): SpeechSection[] {
  const section = (key: string, title: string, texts: string[], spokenTitle = title): SpeechSection => ({
    key, title, chunks: [sentence(spokenTitle), ...texts.filter((t) => t.trim())].flatMap((t) => (t === PAUSE ? [PAUSE] : speechChunks(t))),
  });
  const list = (key: string, title: string, items: string[], intro?: string) => (items.length ? [section(key, title, [...(intro ? [intro] : []), ...items])] : []);
  const many = g.secoes.length > 1;
  const banca = g.perfil_banca?.banca?.trim() || 'banca';
  const questoes = (g.questoes ?? []).filter((q) => !missingMark(q.enunciado)).map((q, i) => questionAloud(q, i + 1)).filter((q) => q.length);
  const out: SpeechSection[] = [
    section('intro', g.titulo, [g.introducao, ...(g.objetivos?.length ? [`Ao final desta aula, você vai saber ${joinSpoken(g.objetivos.map((o) => lowerFirst(o.trim().replace(/[.;]+$/, ''))))}.`] : [])]),
    ...(g.secoes.length ? [] : list('mapa', 'Mapa mental', (g.esquema ?? []).map((e) => `${e.topico}: ${e.itens.join(', ')}.`))),
    ...g.secoes.map((s, i) => {
      // Na ordem da tela: cada caso logo depois do parágrafo que ele aplica.
      const cases = shownCases(s.casos);
      const body = paragraphsOf(s.texto).flatMap((p, j) => [p, ...cases.filter((c) => c.apos === j + 1).flatMap(caseAloud)]);
      return section(`s${i}`, s.titulo, [
        ...body,
        ...s.exemplos.map((e, j) => `${j ? 'Outro exemplo' : 'Um exemplo'}: ${e}`),
        ...(s.como_banca_cobra ? [`Como a ${banca} cobra: ${s.como_banca_cobra}`] : []),
      ], many ? `Parte ${i + 1}: ${s.titulo}` : s.titulo);
    }),
    ...list('mnemonicos', 'Mnemônicos', (g.mnemonicos ?? []).map((m) => `${m.alvo}: ${m.mnemonico}. ${m.explicacao}`)),
    ...list('gatilhos', 'Gatilhos de prova', (g.gatilhos ?? []).map((x) => (/\?\s*$/.test(x.pista) ? `${x.pista} ${x.resposta}` : `Se aparecer ${x.pista}, lembre: ${x.resposta}.`))),
    // Quadro: cada linha como um cartão falado, com o nome de cada coluna antes do valor ("Quem: Defensoria. Benefício: …").
    ...(g.quadros ?? []).map((q, i) => section(`q${i}`, q.titulo, q.linhas.map((l) => l.map((c, j) => {
      const col = q.colunas[j]?.trim() ?? '';
      return col ? `${/[?:]$/.test(col) ? col : `${col}:`} ${sentence(c)}` : sentence(c);
    }).join(' ')), `Quadro: ${q.titulo}`)),
    ...list('lei', 'Lei seca comentada', g.legislacao.map((l) => `${l.ref}: ${l.comentario}`)),
    ...list('memorizar', 'Para memorizar', g.memorizar ?? []),
    ...list('banca', 'O que mais cai', g.pontos_banca),
    ...list('pegadinhas', 'Pegadinhas', g.pegadinhas, `Atenção a ${count(g.pegadinhas.length)} ${g.pegadinhas.length === 1 ? 'pegadinha' : 'pegadinhas'}.`),
    ...list('resumo', 'Resumo', g.resumo, 'Para fechar, o resumo da aula.'),
    ...(questoes.length ? [section('questoes', 'Questões de fixação', [`Agora, ${count(questoes.length)} ${questoes.length === 1 ? 'questão' : 'questões'} no estilo da prova. Depois de cada pergunta há uma pausa: tente responder antes de ouvir a resposta.`, ...questoes.flat()])] : []),
    ...list('perguntas', 'Perguntas de revisão', g.perguntas.flatMap((q, i) => [`Pergunta ${i + 1}: ${q.pergunta}`, PAUSE, q.resposta]), `Por último, ${count(g.perguntas.length)} ${g.perguntas.length === 1 ? 'pergunta' : 'perguntas'} de revisão. Responda em voz alta antes de ouvir a resposta.`),
  ];
  out[out.length - 1]!.chunks.push(...speechChunks(`Aqui termina a aula sobre ${g.titulo}.`));
  return out;
}
