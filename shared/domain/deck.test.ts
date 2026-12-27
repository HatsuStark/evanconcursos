import { describe, expect, it } from 'vitest';
import { DECK_MAX, NEW_PER_DAY, Rating, dayDeck, deckCardsOf, interval, newDeckState, previews, rate, scheduler, upcomingCards } from './deck.ts';

const NOW = new Date('2026-12-27T12:00:00Z');
const END = new Date('2026-12-28T02:59:59Z');
const row = (task_id: string, state: number, due: string, position = 0, created_at = '2026-12-01T00:00:00Z') => ({ task_id, state, due, position, created_at });

describe('agenda pelo FSRS', () => {
  it('cartão novo: Errei volta em 1 min, Bom em 10 min, Fácil em dias', () => {
    const f = scheduler(null, NOW), s = newDeckState(NOW);
    const p = previews(f, s, NOW);
    expect(p[Rating.Again]).toBe('1 min');
    expect(p[Rating.Good]).toBe('10 min');
    expect(p[Rating.Easy]).toMatch(/ d$/);
    const after = rate(f, s, Rating.Good, NOW);
    expect(after.state).toBe(1);
    expect(Date.parse(after.due) - NOW.getTime()).toBe(10 * 60_000);
  });
  it('lembrar de novo espaça mais; errar volta logo', () => {
    const f = scheduler(null, NOW);
    let s = rate(f, newDeckState(NOW), Rating.Easy, NOW);
    const first = Date.parse(s.due) - NOW.getTime();
    s = rate(f, s, Rating.Good, new Date(s.due));
    expect(Date.parse(s.due) - Date.parse(s.last_review!)).toBeGreaterThan(first);
    const lapse = rate(f, s, Rating.Again, new Date(s.due));
    expect(lapse.lapses).toBe(1);
    expect(Date.parse(lapse.due) - Date.parse(lapse.last_review!)).toBeLessThan(60 * 60_000);
  });
  it('nenhum intervalo passa da véspera da prova', () => {
    const f = scheduler('2027-01-10', NOW);
    let s = rate(f, newDeckState(NOW), Rating.Easy, NOW);
    for (let i = 0; i < 5; i++) s = rate(f, s, Rating.Easy, new Date(s.due));
    expect(s.scheduled_days).toBeLessThanOrEqual(13);
  });
});

describe('dayDeck', () => {
  it('vencidos primeiro, depois novos até o limite do dia, sem passar do teto', () => {
    const rows = [
      row('a', 2, '2026-12-27T08:00:00Z'), row('b', 2, '2026-12-20T08:00:00Z'), row('c', 2, '2026-12-30T08:00:00Z'),
      ...Array.from({ length: 30 }, (_, i) => row('n', 0, NOW.toISOString(), i)),
    ];
    const deck = dayDeck(rows, END, 0);
    expect(deck.slice(0, 2).map((r) => r.task_id).sort()).toEqual(['a', 'b']);
    expect(deck.filter((r) => r.state === 0)).toHaveLength(NEW_PER_DAY);
    expect(deck.some((r) => r.task_id === 'c')).toBe(false);
    expect(dayDeck(rows, END, NEW_PER_DAY).filter((r) => r.state === 0)).toHaveLength(0);
    const many = Array.from({ length: 60 }, (_, i) => row(`t${i}`, 2, '2026-12-26T08:00:00Z'));
    expect(dayDeck([...many, ...rows], END, 0)).toHaveLength(DECK_MAX);
  });
  it('novos na ordem da apostila', () => {
    const deck = dayDeck([row('x', 0, NOW.toISOString(), 2), row('x', 0, NOW.toISOString(), 0), row('x', 0, NOW.toISOString(), 1)], END, 0);
    expect(deck.map((r) => r.position)).toEqual([0, 1, 2]);
  });
});

it('só cartões de recordação entram no baralho', () => {
  const cards = deckCardsOf({ perguntas: [{ pergunta: 'P?', resposta: 'R.' }], pegadinhas: ['Dica geral sem aspas'], memorizar: ['Prazo de **15 dias** úteis'] });
  expect(cards.map((c) => c.card.type).sort()).toEqual(['cloze', 'recall']);
  expect(cards.map((c) => c.position)).toEqual([0, 1]);
});

it('intervalo legível e semana à frente', () => {
  expect([interval(60_000), interval(10 * 60_000), interval(3 * 3600_000), interval(4 * 864e5), interval(60 * 864e5), interval(400 * 864e5)])
    .toEqual(['1 min', '10 min', '3 h', '4 d', '2 m', '1,1 a']);
  expect(upcomingCards([{ state: 2, due: '2026-12-28T10:00:00' }, { state: 2, due: '2026-12-30T10:00:00' }, { state: 0, due: '2026-12-28T10:00:00' }], '2026-12-27', 3)).toEqual([1, 0, 1]);
});
