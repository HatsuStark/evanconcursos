// Cartões que errei: cada cartão marcado "Não lembrei" em qualquer revisão volta sozinho, de todos os temas juntos, em
// 1, 3 e 7 dias (caixas 0, 1 e 2). Lembrou na caixa 2: sai. Não lembrou: volta para a caixa 0, amanhã.
// O baralho do dia é curto (até MISSED_DECK cartões, ~12 s cada): os que venceram há mais tempo primeiro.

import { addDays } from './dates.ts';
import type { ReviewCard } from './review-cards.ts';

export const MISSED_DAYS = [1, 3, 7] as const;
export const MISSED_DECK = 15;
export const MISSED_SECONDS = 12;

export interface MissedCardRow { task_id: string; card_id: string; card: MissedCard; box: number; due_on: string; missed_at: string }
// O cartão como estava na revisão, mais o tema (para o rótulo no baralho misturado).
export type MissedCard = Pick<ReviewCard, 'type' | 'front' | 'back' | 'mnemonic' | 'label' | 'tone' | 'answer'> & { theme: string };

export const snapshot = (c: ReviewCard, theme: string): MissedCard =>
  ({ type: c.type, front: c.front, back: c.back, mnemonic: c.mnemonic, label: c.label, tone: c.tone, answer: c.answer, theme });

// Depois da resposta no baralho: null = sai do baralho; senão a caixa e a data da próxima vez.
export function nextMissed(box: number, remembered: boolean, today: string): { box: number; due_on: string } | null {
  if (!remembered) return { box: 0, due_on: addDays(today, MISSED_DAYS[0]) };
  if (box >= MISSED_DAYS.length - 1) return null;
  const b = box + 1;
  return { box: b, due_on: addDays(today, MISSED_DAYS[b]!) };
}

// Baralho do dia: vencidos, do mais antigo para o mais novo, sem dois seguidos do mesmo tema quando dá.
export function missedDeck<T extends Pick<MissedCardRow, 'task_id' | 'due_on' | 'missed_at'>>(rows: T[], today: string, max = MISSED_DECK): T[] {
  const due = rows.filter((r) => r.due_on <= today).sort((a, b) => a.due_on.localeCompare(b.due_on) || a.missed_at.localeCompare(b.missed_at)).slice(0, max);
  const out: T[] = [];
  const left = [...due];
  while (left.length) {
    const i = left.findIndex((r) => r.task_id !== out.at(-1)?.task_id);
    out.push(...left.splice(i < 0 ? 0 : i, 1));
  }
  return out;
}

export const missedMinutes = (n: number) => Math.max(1, Math.round((n * MISSED_SECONDS) / 60));
