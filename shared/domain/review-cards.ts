// Revisão curta em cartões: transforma a folha de memorização em uma sequência curta de cartões. Os de recordação
// (perguntas, gatilhos, mnemônicos e "para memorizar" com número, prazo ou termo destacado, que vira lacuna) escondem a
// resposta; os de leitura (o resto do "para memorizar" e as pegadinhas) só passam.
// Com ficha (review-v4), os cartões saem primeiro dela: como cai, pegadinha, distinção e exemplo pedem resposta; cada
// frase dos blocos vira lacuna no termo destacado; a síntese só passa.
// A memória do aluno (o que já sabe, o que não lembrou, o que já leu) muda a seleção e a ordem da próxima vez.

import type { Ficha } from '../ai/guide.ts';

export type ReviewCardType = 'recall' | 'cue' | 'mnemo' | 'cloze' | 'memo' | 'trap';
export interface ReviewCard {
  id: string; type: ReviewCardType;
  front: string;            // pergunta, pista, alvo do mnemônico, frase com lacuna ou texto de leitura
  back?: string;            // resposta (recordação); na lacuna, a frase inteira com o trecho escondido em **…**
  mnemonic?: string;        // sigla do mnemônico
  label?: string;           // rótulo no estilo da ficha ("Como cai na questão", nome do bloco); sem ele, o do tipo
  tone?: 'dark' | 'red';    // cor do rótulo da ficha
  answer?: 'Certo' | 'Errado'; // cartão de certo ou errado: o estudante responde tocando, e o app corrige
}
export interface ReviewSheet {
  perguntas?: { pergunta: string; resposta: string }[];
  gatilhos?: { pista: string; resposta: string }[];
  mnemonicos?: { alvo: string; mnemonico: string; explicacao: string }[];
  memorizar?: string[];
  pegadinhas?: string[];
  ficha?: Ficha;
}
export interface ReviewMemory { known: string[]; missed: string[]; seen: string[] }
export const emptyMemory = (): ReviewMemory => ({ known: [], missed: [], seen: [] });

// Poucos de leitura: os alunos preferem os de certo ou errado e os de completar (2026-12-27), que vêm primeiro.
export const MAX_READ_CARDS = 3, MAX_CARDS = 16;
export const asksRecall = (t: ReviewCardType) => t === 'recall' || t === 'cue' || t === 'mnemo' || t === 'cloze';
export const favoriteCard = (c: Pick<ReviewCard, 'type' | 'answer'>) => !!c.answer || c.type === 'cloze';

// Pegadinha escrita como frase entre aspas e a correção ("\"A ação é sempre pública\": errado, a lei pode…"): vira cartão de
// certo ou errado. Sem aspas no começo (dica geral de prova), continua de leitura.
export function trapAsTrueFalse(text: string): { claim: string; why: string } | null {
  const m = /^\s*["“]([^"”]{8,})["”]\s*[:.,;—–-]?\s*(.*)$/s.exec(text);
  if (!m) return null;
  const claim = m[1]!.trim().replace(/[.]$/, ''), why = m[2]!.replace(/^(errad[oa]|incorret[oa]|falso)\s*[:.,;—–-]?\s*/i, '').trim();
  return why ? { claim, why: why.charAt(0).toUpperCase() + why.slice(1) } : null;
}

// Lacuna do "para memorizar": o que se decora é número com unidade ("2 a 12 anos", "15 dias úteis"), fração ou maioria
// ("dois terços", "1/3", "maioria absoluta") ou, sem isso, o trecho que a IA destacou em **…**. Sem nada disso, null.
const NUM = String.raw`(?:\d+(?:[.,]\d+)?|um|uma|dois|duas|três|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|quinze|vinte|trinta|quarenta|sessenta|noventa|cem|cento e vinte|cento e oitenta)`;
const UNIT = String.raw`(?:dias?(?: úteis| corridos)?|anos?|meses|mês|horas?|minutos?|semanas?|salários?(?: mínimos?)?|%|por cento|vezes|membros|votos|deputados|senadores|ministros|juízes|vereadores)`;
const CLOZE_PATTERNS = [
  new RegExp(String.raw`(?<![\p{L}\d])${NUM}(?:\s*(?:a|e|ou|até)\s*${NUM})?\s*${UNIT}(?![\p{L}])`, 'iu'),
  new RegExp(String.raw`(?<![\p{L}\d.,\/])(?:[1-9]\/[1-9](?![\d\/])|(?:um|dois|três|quatro) (?:terços?|quartos?|quintos?)|metade|maioria (?:absoluta|simples|relativa|qualificada))(?![\p{L}])`, 'iu'),
];
export const CLOZE_BLANK = '_____';
export function clozeOf(text: string): { front: string; back: string } | null {
  const plain = text.replace(/\*\*/g, '');
  for (const re of CLOZE_PATTERNS) {
    const m = re.exec(plain);
    if (m) return { front: plain.slice(0, m.index) + CLOZE_BLANK + plain.slice(m.index + m[0].length), back: plain.slice(0, m.index) + `**${m[0]}**` + plain.slice(m.index + m[0].length) };
  }
  const b = /\*\*([^*]{2,60})\*\*/.exec(text);
  if (!b) return null;
  return { front: (text.slice(0, b.index) + CLOZE_BLANK + text.slice(b.index + b[0].length)).replace(/\*\*/g, ''), back: text };
}

// Id estável pelo conteúdo: a mesma revisão gera os mesmos ids em qualquer aparelho.
function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
const card = (type: ReviewCardType, front: string, extra: Omit<ReviewCard, 'id' | 'type' | 'front'> = {}): ReviewCard =>
  ({ id: `${type}-${hash(front + '|' + (extra.back ?? ''))}`, type, front, ...extra });

// Intercala listas: um de cada por vez, para não emendar vários cartões iguais.
function interleave<T>(lists: T[][]): T[] {
  const out: T[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]!);
  return out;
}

export function allReviewCards(s: ReviewSheet): ReviewCard[] {
  const clean = (t?: string) => (t ?? '').trim();
  const cues = (s.gatilhos ?? []).filter((x) => clean(x.pista) && clean(x.resposta)).map((x) => card('cue', clean(x.pista), { back: clean(x.resposta) }));
  const recalls = (s.perguntas ?? []).filter((x) => clean(x.pergunta) && clean(x.resposta)).map((x) => card('recall', clean(x.pergunta), { back: clean(x.resposta) }));
  const mnemos = (s.mnemonicos ?? []).filter((x) => clean(x.mnemonico)).map((x) => card('mnemo', clean(x.alvo), { mnemonic: clean(x.mnemonico), back: clean(x.explicacao) }));
  const memoTexts = (s.memorizar ?? []).map(clean).filter(Boolean);
  const clozes = memoTexts.flatMap((t) => { const c = clozeOf(t); return c ? [card('cloze', c.front, { back: c.back })] : []; });
  const memos = memoTexts.filter((t) => !clozeOf(t)).map((t) => card('memo', t));
  const trapTexts = (s.pegadinhas ?? []).map(clean).filter(Boolean);
  const tfTraps = trapTexts.flatMap((t) => { const x = trapAsTrueFalse(t); return x ? [card('recall', `Julgue: ${x.claim}.`, { back: `**Errado.** ${x.why}`, label: 'Certo ou errado?', tone: 'red', answer: 'Errado' })] : []; });
  const traps = trapTexts.filter((t) => !trapAsTrueFalse(t)).map((t) => card('trap', t));
  const f = s.ficha;
  if (!f) return [...interleave([tfTraps, clozes, cues, recalls, mnemos]), ...interleave([memos, traps])];
  const fAsks = [
    clean(f.como_cai.afirmacao) && card('recall', `Julgue: ${clean(f.como_cai.afirmacao)}`, { back: `**${f.como_cai.gabarito}.** ${clean(f.como_cai.explicacao)}`, label: 'Como cai na questão', tone: 'dark', answer: f.como_cai.gabarito }),
    clean(f.pegadinha.explicacao) && card('recall', `Julgue: ${clean(f.pegadinha.frase)}`, { back: `**Errado.** ${clean(f.pegadinha.explicacao)}`, label: 'Pegadinha', tone: 'red', answer: 'Errado' }),
    clean(f.distincao.explicacao) && card('recall', `Qual a diferença? ${clean(f.distincao.termos)}`, { back: clean(f.distincao.explicacao), label: 'Distinção essencial', tone: 'dark' }),
    clean(f.exemplo.solucao) && card('recall', `${clean(f.exemplo.situacao)} Qual a solução?`, { back: clean(f.exemplo.solucao), label: 'Exemplo curto', tone: 'dark' }),
  ].filter((c): c is ReviewCard => !!c);
  const blocks = interleave(f.blocos.map((b, i) => b.itens.flatMap((t) => {
    const c = clozeOf(clean(t));
    return c ? [card('cloze', c.front, { back: c.back, label: b.titulo.replace(/\*\*/g, ''), tone: i % 3 === 0 ? 'dark' as const : 'red' as const })] : [];
  })));
  const synth = clean(f.sintese) ? [card('memo', f.sintese.replace(/\*\*/g, ''), { label: 'Síntese', tone: 'dark' })] : [];
  // Com ficha, as listas antigas costumam repetir o mesmo fato com outras palavras (a posse "investe no cargo" virava
  // lacuna, leitura e pergunta): os da ficha ficam todos, e dos outros saem os que repetem um que ficou, nesta ordem.
  const keep = distinct([...fAsks, ...blocks], [tfTraps, clozes, mnemos, cues, recalls, memos, traps].flat());
  const kept = (l: ReviewCard[]) => l.filter((c) => keep.has(c));
  return [...interleave([fAsks, blocks, tfTraps, clozes, cues, mnemos, recalls].map(kept)), ...interleave([synth, kept(memos), kept(traps)])];
}

// Palavras de conteúdo de um cartão (frente e verso), sem acento, para comparar cartões entre si.
const FILLER = new Set(['julgue', 'certo', 'errado', 'qual', 'quais', 'diferenca', 'solucao', 'segundo', 'sendo', 'esta', 'este', 'essa', 'esse', 'isso', 'pode', 'deve', 'todos', 'todas', 'mesmo', 'apenas', 'desde', 'cada', 'outro', 'outra', 'para', 'como', 'pela', 'pelo', 'entre', 'quando', 'onde', 'sobre', 'mais', 'menos', 'nao', 'sim', 'artigo']);
export function cardWords(c: Pick<ReviewCard, 'front' | 'back'>): Set<string> {
  const text = `${c.front} ${c.back ?? ''}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\*\*|_+/g, ' ');
  return new Set((text.match(/[a-z0-9]{4,}/g) ?? []).filter((w) => !FILLER.has(w)));
}
// Dois cartões dizem a mesma coisa quando 60% das palavras do menor estão no outro (o menor com 3 palavras ou mais).
export const SAME_CARD = 0.6;
export function sameCard(a: Set<string>, b: Set<string>) {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size < 3) return false;
  let hit = 0;
  for (const w of small) if (big.has(w)) hit++;
  return hit / small.size >= SAME_CARD;
}
// Nota da IA sobre o próprio material ("não consta nos trechos fornecidos"): não é conteúdo para o aluno.
const META_NOTE = /trechos? fornecidos?|textos? fornecidos?|material fornecido|n[ãa]o consta[m]? n[oa]s? (trechos?|textos?|material|fontes?)/i;
// `fixed` ficam sempre; dos `cards`, na ordem dada, fica o que não repete um que já ficou.
function distinct(fixed: ReviewCard[], cards: ReviewCard[]): Set<ReviewCard> {
  const kept = fixed.map((c) => ({ c, w: cardWords(c) }));
  for (const c of cards) {
    if (META_NOTE.test(`${c.front} ${c.back ?? ''}`)) continue;
    const w = cardWords(c);
    if (!kept.some((k) => sameCard(k.w, w))) kept.push({ c, w });
  }
  return new Set(kept.map((k) => k.c));
}

// Sequência do dia: sai o que o aluno já sabe; o que ele não lembrou vem primeiro; dos cartões de leitura, os ainda não
// lidos têm preferência. Um cartão de leitura a cada dois de recordação. Se ele já sabe tudo, a revisão volta inteira.
export function buildReviewDeck(s: ReviewSheet, mem: ReviewMemory = emptyMemory()): { cards: ReviewCard[]; restarted: boolean } {
  const all = allReviewCards(s);
  const known = new Set(mem.known), missed = new Set(mem.missed), seen = new Set(mem.seen);
  let asks = all.filter((c) => asksRecall(c.type) && !known.has(c.id));
  const restarted = !asks.length && all.some((c) => asksRecall(c.type));
  if (restarted) asks = all.filter((c) => asksRecall(c.type));
  // O que não lembrou da outra vez primeiro; depois os de certo ou errado e de completar; perguntas abertas por último.
  const rank = (c: ReviewCard) => (missed.has(c.id) ? 0 : favoriteCard(c) ? 1 : 2);
  asks = asks.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map((x) => x.c);
  const reads = all.filter((c) => !asksRecall(c.type));
  const ordered = [...reads.filter((c) => !seen.has(c.id)), ...reads.filter((c) => seen.has(c.id))].slice(0, MAX_READ_CARDS);
  const cards: ReviewCard[] = [];
  let a = 0, r = 0;
  while ((a < asks.length || r < ordered.length) && cards.length < MAX_CARDS) {
    for (let k = 0; k < 2 && a < asks.length && cards.length < MAX_CARDS; k++) cards.push(asks[a++]!);
    if (r < ordered.length && cards.length < MAX_CARDS) cards.push(ordered[r++]!);
  }
  return { cards, restarted };
}

export type CardAnswer = 'know' | 'again' | 'read';
// Atualiza a memória com as respostas do dia. Se a revisão recomeçou (já sabia tudo), zera o "já sei".
export function rememberAnswers(mem: ReviewMemory, answers: Record<string, CardAnswer>, restarted = false): ReviewMemory {
  const known = new Set(restarted ? [] : mem.known), missed = new Set(mem.missed), seen = new Set(mem.seen);
  for (const [id, a] of Object.entries(answers)) {
    if (a === 'know') { known.add(id); missed.delete(id); }
    else if (a === 'again') { missed.add(id); known.delete(id); }
    else seen.add(id);
  }
  return { known: [...known], missed: [...missed], seen: [...seen] };
}

export type ReviewVerdict = 'lembrei' | 'parcial' | 'esqueci';
// Resultado sugerido para a revisão de teoria: 80% ou mais lembrados = bem; metade ou mais = em parte.
export function suggestVerdict(right: number, total: number): ReviewVerdict {
  if (!total) return 'lembrei';
  const p = right / total;
  return p >= 0.8 ? 'lembrei' : p >= 0.5 ? 'parcial' : 'esqueci';
}
