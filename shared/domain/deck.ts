// Baralho do dia, estilo Anki: cada cartão de recordação da revisão curta de cada tema estudado tem a sua agenda pelo
// FSRS (ts-fsrs, o algoritmo do Anki atual), com retenção alvo de 90% e nenhum intervalo passando da véspera da prova.
// Por dia: os cartões que venceram (os mais atrasados primeiro) e poucos novos, na ordem da apostila, até ~10 min.
// Quatro botões, como no Anki: Errei, Difícil, Bom, Fácil. No de certo ou errado, errar já é "Errei".

import { createEmptyCard, fsrs, generatorParameters, Rating, State, type Card, type Grade } from 'ts-fsrs';
import { asksRecall, allReviewCards, type ReviewCard, type ReviewSheet } from './review-cards.ts';

export const DECK_MINUTES = 10, CARD_SECONDS = 15;
export const DECK_MAX = Math.round((DECK_MINUTES * 60) / CARD_SECONDS); // 40 cartões
export const NEW_PER_DAY = 15;
export const RETENTION = 0.9;
// Cartão que volta em até tanto tempo (os passos de aprendizado de 1 e 10 min): repete na mesma sessão.
export const REQUEUE_MS = 20 * 60_000;

export { Rating };
export type DeckGrade = Grade;
export const GRADES: { grade: Grade; label: string; key: string }[] = [
  { grade: Rating.Again, label: 'Errei', key: '1' },
  { grade: Rating.Hard, label: 'Difícil', key: '2' },
  { grade: Rating.Good, label: 'Bom', key: '3' },
  { grade: Rating.Easy, label: 'Fácil', key: '4' },
];

// O cartão como ficou na revisão curta (sem id: a chave é task_id + card_id).
export type DeckCardContent = Pick<ReviewCard, 'type' | 'front' | 'back' | 'mnemonic' | 'label' | 'tone' | 'answer'>;
export interface DeckRow {
  task_id: string; card_id: string; card: DeckCardContent; position: number;
  due: string; stability: number; difficulty: number; scheduled_days: number; reps: number; lapses: number; learning_steps: number;
  state: number; last_review: string | null; created_at: string;
}
export type DeckState = Pick<DeckRow, 'due' | 'stability' | 'difficulty' | 'scheduled_days' | 'reps' | 'lapses' | 'learning_steps' | 'state' | 'last_review'>;

// Cartões do tema que entram no baralho: só os de recordação (os de leitura não têm o que lembrar).
export function deckCardsOf(sheet: ReviewSheet): { card_id: string; card: DeckCardContent; position: number }[] {
  return allReviewCards(sheet).filter((c) => asksRecall(c.type)).map((c, position) => ({
    card_id: c.id, position, card: { type: c.type, front: c.front, back: c.back, mnemonic: c.mnemonic, label: c.label, tone: c.tone, answer: c.answer },
  }));
}

const DAY = 864e5;
// Agendador do plano: intervalo máximo até a véspera da prova (sem prova pela frente, o padrão do FSRS).
export function scheduler(examDate: string | null, now: Date) {
  const days = examDate ? Math.floor((Date.parse(`${examDate}T12:00:00`) - now.getTime()) / DAY) - 1 : 0;
  return fsrs(generatorParameters({ request_retention: RETENTION, enable_fuzz: true, ...(days >= 1 ? { maximum_interval: days } : {}) }));
}

const toCard = (s: DeckState): Card => ({
  due: new Date(s.due), stability: s.stability, difficulty: s.difficulty, scheduled_days: s.scheduled_days, reps: s.reps, lapses: s.lapses,
  learning_steps: s.learning_steps, state: s.state as State, last_review: s.last_review ? new Date(s.last_review) : undefined, elapsed_days: 0,
} as Card);
const fromCard = (c: Card): DeckState => ({
  due: c.due.toISOString(), stability: c.stability, difficulty: c.difficulty, scheduled_days: c.scheduled_days, reps: c.reps, lapses: c.lapses,
  learning_steps: c.learning_steps, state: c.state, last_review: c.last_review ? c.last_review.toISOString() : null,
});
export const newDeckState = (now: Date): DeckState => fromCard(createEmptyCard(now));

// Resposta: o estado novo do cartão.
export function rate(f: ReturnType<typeof scheduler>, s: DeckState, grade: Grade, now: Date): DeckState {
  return fromCard(f.next(toCard(s), now, grade).card);
}

// Quando volta, por botão, para mostrar embaixo de cada um (como o Anki): "1 min", "10 min", "4 d", "2 m", "1 a".
export function previews(f: ReturnType<typeof scheduler>, s: DeckState, now: Date): Record<Grade, string> {
  const r = f.repeat(toCard(s), now);
  const out = {} as Record<Grade, string>;
  for (const { grade } of GRADES) out[grade] = interval(r[grade].card.due.getTime() - now.getTime());
  return out;
}
export function interval(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  if (min < 60 * 24) return `${Math.round(min / 60)} h`;
  const d = Math.round(min / 1440);
  if (d < 31) return `${d} d`;
  if (d < 365) return `${Math.round(d / 30)} m`;
  return `${(d / 365).toFixed(d < 3650 ? 1 : 0).replace('.0', '').replace('.', ',')} a`;
}

// Baralho do dia: os que venceram até o fim de hoje (os mais atrasados primeiro) e os novos que ainda cabem no dia
// (NEW_PER_DAY menos os novos já vistos hoje), na ordem da apostila e dos temas mais antigos; tudo até DECK_MAX.
// Vencidos têm preferência sobre os novos. Sem dois seguidos do mesmo tema quando dá.
export function dayDeck<T extends Pick<DeckRow, 'task_id' | 'state' | 'due' | 'position' | 'created_at'>>(rows: T[], endOfToday: Date, newSeenToday: number, max = DECK_MAX): T[] {
  const end = endOfToday.getTime();
  const due = rows.filter((r) => r.state !== State.New && Date.parse(r.due) <= end).sort((a, b) => a.due.localeCompare(b.due));
  const fresh = rows.filter((r) => r.state === State.New).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.task_id.localeCompare(b.task_id) || a.position - b.position);
  const pick = [...due.slice(0, max), ...fresh.slice(0, Math.max(0, Math.min(NEW_PER_DAY - newSeenToday, max - Math.min(due.length, max))))];
  const out: T[] = [];
  const left = [...pick];
  while (left.length) {
    const i = left.findIndex((r) => r.task_id !== out.at(-1)?.task_id);
    out.push(...left.splice(i < 0 ? 0 : i, 1));
  }
  return out;
}

// Quantos cartões vencem por dia nos próximos `days` dias (amanhã em diante), para a tela mostrar a semana.
export function upcomingCards(rows: Pick<DeckRow, 'state' | 'due'>[], today: string, days = 7): number[] {
  const base = Date.parse(`${today}T00:00:00`);
  return Array.from({ length: days }, (_, i) => {
    const from = base + (i + 1) * DAY, to = from + DAY;
    return rows.filter((r) => r.state !== State.New && Date.parse(r.due) >= from && Date.parse(r.due) < to).length;
  });
}

export const deckMinutes = (n: number) => Math.max(1, Math.round((n * CARD_SECONDS) / 60));
// Revisão do tema com dois botões (revisão livre): "Não lembrei" = Errei, "Já sei" = Bom.
export const themeGrade = (remembered: boolean): Grade => (remembered ? Rating.Good : Rating.Again);
