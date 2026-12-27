import { describe, expect, it } from 'vitest';
import { missedDeck, missedMinutes, nextMissed, snapshot } from './missed-cards.ts';

const T = '2026-12-27';
const row = (task_id: string, due_on: string, missed_at = '2026-12-20T10:00:00Z') => ({ task_id, due_on, missed_at });

describe('nextMissed', () => {
  it('lembrou: 1 → 3 → 7 dias e sai', () => {
    expect(nextMissed(0, true, T)).toEqual({ box: 1, due_on: '2026-12-30' });
    expect(nextMissed(1, true, T)).toEqual({ box: 2, due_on: '2027-01-03' });
    expect(nextMissed(2, true, T)).toBeNull();
  });
  it('não lembrou: volta amanhã, na caixa 0', () => {
    expect(nextMissed(2, false, T)).toEqual({ box: 0, due_on: '2026-12-28' });
  });
});

describe('missedDeck', () => {
  it('só os vencidos, os mais antigos primeiro, até o teto', () => {
    const deck = missedDeck([row('a', '2026-12-26'), row('b', '2026-12-28'), row('c', '2026-12-20')], T);
    expect(deck.map((r) => r.task_id)).toEqual(['c', 'a']);
    expect(missedDeck(Array.from({ length: 30 }, (_, i) => row(`t${i}`, T)), T)).toHaveLength(15);
  });
  it('evita dois seguidos do mesmo tema', () => {
    const deck = missedDeck([row('a', '2026-12-20'), row('a', '2026-12-21'), row('b', '2026-12-22')], T);
    expect(deck.map((r) => r.task_id)).toEqual(['a', 'b', 'a']);
  });
});

it('snapshot guarda o cartão e o tema; minutos do baralho', () => {
  expect(snapshot({ id: 'x', type: 'cloze', front: 'F', back: 'B' }, 'Posse')).toEqual({ type: 'cloze', front: 'F', back: 'B', mnemonic: undefined, label: undefined, tone: undefined, answer: undefined, theme: 'Posse' });
  expect(missedMinutes(15)).toBe(3);
  expect(missedMinutes(1)).toBe(1);
});
