// Revisão de hoje, numa conta só: o número da barra lateral, o topo da tela Revisões e a sessão usam as mesmas regras
// (dailyReviews/weeklyState em shared/domain/theory-reviews.ts).
import { dailyReviews, weeklyState } from '../../../shared/domain/theory-reviews.ts';
import { today, useActivePlan } from './plans.ts';
import { useDueCounts } from './practice.ts';
import { useTheoryReviews } from './theoryReviews.ts';

// Estimativa de tempo, em minutos: revisão curta de um tema, questão errada refeita, flashcard.
const MIN_THEME = 4, MIN_ERROR = 1.5, MIN_CARD = 0.5;

// Dia comum: até 3 temas; erros e flashcards esperam a revisão da semana. No dia da semanal (ou depois,
// enquanto não for feita): tudo o que venceu. Sem semanal pela frente: até 5 temas e o resto também.
export function useReviewToday() {
  const active = useActivePlan();
  const planId = active.data?.plan.id;
  const reviews = useTheoryReviews(planId);
  const due = useDueCounts(planId);
  const t0 = today();
  const weekly = weeklyState(active.data?.tasks ?? [], t0);
  const daily = dailyReviews(reviews.data ?? [], t0, weekly);
  const extras = daily.mode !== 'daily';
  const errors = due.data?.errors ?? 0, cards = due.data?.cards ?? 0;
  const nErrors = extras ? errors : 0, nCards = extras ? cards : 0;
  const total = daily.themes.length + nErrors + nCards;
  const minutes = Math.max(1, Math.round(daily.themes.length * MIN_THEME + nErrors * MIN_ERROR + nCards * MIN_CARD));
  return {
    active, reviews, today: t0, ...daily, weekly: weekly.open, nextWeekly: weekly.next?.date ?? null,
    errors, cards, nErrors, nCards, total, minutes,
  };
}
