// Revisão de hoje, numa conta só: o número da barra lateral, o topo da tela Revisões e a sessão usam as mesmas regras
// (dailyReviews/weeklyState em shared/domain/theory-reviews.ts; na semanal, buildWeeklyQueue em weekly-review.ts).
import { PRACTICE_MIN_PER_QUESTION } from '../../../shared/domain/scheduler.ts';
import { dailyReviews, weeklyState } from '../../../shared/domain/theory-reviews.ts';
import { buildWeeklyQueue, THEME_MIN, weeklyReviewBudget } from '../../../shared/domain/weekly-review.ts';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { syncDeck, useDeckCount } from './deck.ts';
import { today, useActivePlan } from './plans.ts';
import { useDueCounts } from './practice.ts';
import { useTheoryReviews } from './theoryReviews.ts';

// Estimativa de tempo, em minutos: revisão curta de um tema, questão errada refeita, flashcard.
const MIN_THEME = THEME_MIN, MIN_ERROR = 1.5, MIN_CARD = 0.5;

// Dia comum: até 3 temas; erros e flashcards esperam a revisão da semana. No dia da semanal (ou depois, enquanto não for
// feita): o que cabe no bloco dela, como a sessão monta (o resto fica para a semana seguinte), mais as questões da semana.
// Sem semanal pela frente: até 5 temas e o resto também.
export function useReviewToday() {
  const active = useActivePlan();
  const planId = active.data?.plan.id;
  const reviews = useTheoryReviews(planId);
  const due = useDueCounts(planId);
  // Baralho do dia (cartões, estilo Anki): quantos para hoje; e a entrada dos cartões dos temas estudados, em segundo plano.
  const qc = useQueryClient();
  const deck = useDeckCount(planId);
  const deckToday = deck.data?.today ?? 0;
  useEffect(() => {
    if (planId && reviews.data) void syncDeck(planId, reviews.data.map((r) => r.task_id), () => void qc.invalidateQueries({ queryKey: ['deck', planId] }));
  }, [planId, reviews.data, qc]);
  const t0 = today();
  const weekly = weeklyState(active.data?.tasks ?? [], t0);
  const daily = dailyReviews(reviews.data ?? [], t0, weekly);
  const extras = daily.mode !== 'daily';
  const errors = due.data?.errors ?? 0, cards = due.data?.cards ?? 0;
  let themes = daily.themes, nErrors = extras ? errors : 0, deferred = daily.deferred, practice = 0;
  const nCards = extras ? cards : 0;
  if (weekly.open) {
    // Aqui os erros ainda não estão ligados aos temas: entram depois deles, como na sessão os que sobram.
    const q = buildWeeklyQueue(daily.themes, Array.from({ length: errors }, (_, i) => ({ qid: String(i), session_id: null })), weeklyReviewBudget(weekly.open), t0);
    themes = q.steps.map((s) => s.theme);
    nErrors = q.loose.length;
    deferred = q.deferredThemes;
    practice = weekly.open.goal_questions ?? 0;
  }
  const total = themes.length + nErrors + nCards;
  const minutes = Math.max(1, Math.round(themes.length * MIN_THEME + nErrors * MIN_ERROR + nCards * MIN_CARD + practice * PRACTICE_MIN_PER_QUESTION));
  return {
    active, reviews, today: t0, ...daily, themes, deferred, weekly: weekly.open, nextWeekly: weekly.next?.date ?? null,
    errors, cards, nErrors, nCards, practice, total, minutes, deck, deckToday,
  };
}
