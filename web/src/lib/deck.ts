// Baralho do dia (tabelas deck_cards e deck_reviews): leitura do baralho, entrada dos cartões dos temas estudados e
// gravação de cada resposta. Regras (FSRS, teto do dia, novos por dia) em shared/domain/deck.ts.
import { useQuery } from '@tanstack/react-query';
import { DECK_MAX, NEW_PER_DAY, dayDeck, deckCardsOf, newDeckState, rate, scheduler, themeGrade, type DeckGrade, type DeckRow, type DeckState } from '../../../shared/domain/deck.ts';
import type { ReviewCard, ReviewSheet } from '../../../shared/domain/review-cards.ts';
import { fetchGuide } from '../components/GuidePanel.tsx';
import { supabase } from './supabase.ts';

export interface DeckItem extends DeckRow { task: { title: string; subject_id: string | null } }
const STATE_COLS = 'due, stability, difficulty, scheduled_days, reps, lapses, learning_steps, state, last_review';

const dayBounds = (now = new Date()) => {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setDate(end.getDate() + 1); end.setMilliseconds(-1);
  return { start, end };
};

// Novos já vistos hoje (contam no limite diário de novos), em todos os planos do estudante.
async function newSeenToday() {
  const { count } = await supabase.from('deck_reviews').select('id', { count: 'exact', head: true }).eq('state', 0).gte('reviewed_at', dayBounds().start.toISOString());
  return count ?? 0;
}

// Baralho de hoje, já na ordem: os vencidos até o fim do dia e os novos que cabem.
export const useDeck = (planId: string | undefined) => useQuery({
  queryKey: ['deck', planId],
  enabled: !!planId,
  queryFn: async () => {
    const { end } = dayBounds();
    const [{ data, error }, seen] = await Promise.all([
      supabase.from('deck_cards').select(`task_id, card_id, card, position, created_at, ${STATE_COLS}, task:tasks!inner(plan_id, title, subject_id)`)
        .eq('task.plan_id', planId!).or(`state.eq.0,due.lte.${end.toISOString()}`).order('due').limit(3000),
      newSeenToday(),
    ]);
    if (error) throw new Error(error.message);
    return dayDeck((data ?? []) as unknown as DeckItem[], end, seen);
  },
});

// Só os números (barra lateral e topo da tela Revisões): cartões para hoje, cartões no baralho e os de cada um dos próximos dias.
export const useDeckCount = (planId: string | undefined) => useQuery({
  queryKey: ['deck', planId, 'count'],
  enabled: !!planId,
  staleTime: 60_000,
  queryFn: async () => {
    const { end } = dayBounds();
    const base = () => supabase.from('deck_cards').select('task_id, task:tasks!inner(plan_id)', { count: 'exact', head: true }).eq('task.plan_id', planId!);
    const week = new Date(end.getTime() + 7 * 864e5);
    const [due, fresh, total, seen, ahead] = await Promise.all([
      base().neq('state', 0).lte('due', end.toISOString()),
      base().eq('state', 0),
      base(),
      newSeenToday(),
      supabase.from('deck_cards').select('due, state, task:tasks!inner(plan_id)').eq('task.plan_id', planId!).neq('state', 0).gt('due', end.toISOString()).lte('due', week.toISOString()).limit(5000),
    ]);
    const today = Math.min(DECK_MAX, (due.count ?? 0) + Math.max(0, Math.min(fresh.count ?? 0, NEW_PER_DAY - seen)));
    return { today, total: total.count ?? 0, fresh: fresh.count ?? 0, ahead: (ahead.data ?? []) as { due: string; state: number }[] };
  },
});

// Entrada no baralho: temas estudados (com revisão de teoria) que ainda não têm cartões, dos mais antigos para os mais
// novos, até 2 por vez e só enquanto houver poucos novos esperando. A revisão curta do tema é buscada (e gerada, se ainda
// não existir, como acontecia na revisão do tema). Uma vez por plano a cada abertura do app; roda em segundo plano.
const synced = new Set<string>();
export async function syncDeck(planId: string, themeTaskIds: string[], onDone: () => void) {
  if (synced.has(planId)) return;
  synced.add(planId);
  try {
    const [{ data: have }, { count: fresh }] = await Promise.all([
      supabase.from('deck_cards').select('task_id, task:tasks!inner(plan_id)').eq('task.plan_id', planId).limit(10000),
      supabase.from('deck_cards').select('task_id, task:tasks!inner(plan_id)', { count: 'exact', head: true }).eq('task.plan_id', planId).eq('state', 0),
    ]);
    if ((fresh ?? 0) >= NEW_PER_DAY * 2) return;
    const known = new Set((have ?? []).map((r) => r.task_id as string));
    const missing = themeTaskIds.filter((id) => !known.has(id)).slice(0, 2);
    let added = 0;
    for (const taskId of missing) {
      const r = await fetchGuide(taskId, 'revisao', () => false, () => {}).catch(() => null);
      const cards = r?.guide?.content ? deckCardsOf(r.guide.content as unknown as ReviewSheet) : [];
      if (!cards.length) continue;
      const { error } = await supabase.from('deck_cards').upsert(cards.map((c) => ({ task_id: taskId, ...c })), { onConflict: 'owner_id,task_id,card_id', ignoreDuplicates: true });
      if (error) console.error('deck sync:', error.message); else added += cards.length;
    }
    if (added) onDone();
  } catch (e) {
    synced.delete(planId);
    console.error('deck sync:', (e as Error).message);
  }
}

// Resposta no baralho: grava o estado novo e a resposta. Devolve o estado novo.
export async function rateDeck(row: Pick<DeckRow, 'task_id' | 'card_id'> & DeckState, grade: DeckGrade, examDate: string | null, answerMs: number, source: 'deck' | 'theme' = 'deck') {
  const now = new Date();
  const next = rate(scheduler(examDate, now), row, grade, now);
  const { error } = await supabase.from('deck_cards').update({ ...next, updated_at: now.toISOString() }).eq('task_id', row.task_id).eq('card_id', row.card_id);
  if (error) throw new Error(error.message);
  const { error: logError } = await supabase.from('deck_reviews').insert({
    task_id: row.task_id, card_id: row.card_id, rating: grade, state: row.state, due: next.due, stability: next.stability, difficulty: next.difficulty,
    scheduled_days: next.scheduled_days, answer_ms: Math.min(3_600_000, Math.max(0, Math.round(answerMs))), source,
  });
  if (logError) console.error('deck_reviews:', logError.message);
  return next;
}

// Revisão livre de um tema (dois botões): a resposta também conta na agenda do cartão. Cartão que ainda não está no
// baralho entra nessa hora.
export async function rateFromTheme(taskId: string, card: ReviewCard, remembered: boolean, examDate: string | null, answerMs: number) {
  try {
    const { data } = await supabase.from('deck_cards').select(STATE_COLS).eq('task_id', taskId).eq('card_id', card.id).maybeSingle();
    let state = data as DeckState | null;
    if (!state) {
      state = newDeckState(new Date());
      const content = { type: card.type, front: card.front, back: card.back, mnemonic: card.mnemonic, label: card.label, tone: card.tone, answer: card.answer };
      const { error } = await supabase.from('deck_cards').insert({ task_id: taskId, card_id: card.id, card: content, ...state });
      if (error) throw new Error(error.message);
    }
    await rateDeck({ task_id: taskId, card_id: card.id, ...state }, themeGrade(remembered), examDate, answerMs, 'theme');
  } catch (e) { console.error('deck theme:', (e as Error).message); }
}
