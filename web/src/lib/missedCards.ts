// Cartões que errei (tabela missed_cards): gravados quando o estudante marca "Não lembrei" numa revisão, e o baralho
// do dia, de todos os temas do plano. Regras em shared/domain/missed-cards.ts.
import { useQuery } from '@tanstack/react-query';
import { missedDeck, nextMissed, snapshot, type MissedCardRow } from '../../../shared/domain/missed-cards.ts';
import type { ReviewCard } from '../../../shared/domain/review-cards.ts';
import { addDays } from '../../../shared/domain/dates.ts';
import { today } from './plans.ts';
import { supabase } from './supabase.ts';

// Não lembrou na revisão do tema: entra (ou volta) na caixa 0, para amanhã.
export async function recordMissed(taskId: string, card: ReviewCard, theme: string) {
  const { error } = await supabase.from('missed_cards').upsert({
    task_id: taskId, card_id: card.id, card: snapshot(card, theme), box: 0, due_on: addDays(today(), 1), updated_at: new Date().toISOString(),
  });
  if (error) console.error('missed_cards:', error.message);
}
// Lembrou na revisão do tema: o cartão sai do baralho dos errados.
export async function clearMissed(taskId: string, cardId: string) {
  const { error } = await supabase.from('missed_cards').delete().eq('task_id', taskId).eq('card_id', cardId);
  if (error) console.error('missed_cards:', error.message);
}
// Resposta no baralho dos errados.
export async function answerMissed(row: Pick<MissedCardRow, 'task_id' | 'card_id' | 'box'>, remembered: boolean) {
  const next = nextMissed(row.box, remembered, today());
  const q = next
    ? supabase.from('missed_cards').update({ ...next, updated_at: new Date().toISOString() })
    : supabase.from('missed_cards').delete();
  const { error } = await q.eq('task_id', row.task_id).eq('card_id', row.card_id);
  if (error) throw new Error(error.message);
}

// Cartões do plano que venceram até hoje, já na ordem do baralho.
export const useMissedDeck = (planId: string | undefined) => useQuery({
  queryKey: ['missed-cards', planId],
  enabled: !!planId,
  queryFn: async () => {
    const { data, error } = await supabase.from('missed_cards').select('task_id, card_id, card, box, due_on, missed_at, task:tasks!inner(plan_id)')
      .eq('task.plan_id', planId!).lte('due_on', today()).order('due_on').limit(200);
    if (error) throw new Error(error.message);
    return missedDeck((data ?? []) as unknown as MissedCardRow[], today());
  },
});
