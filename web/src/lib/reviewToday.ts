// Revisão de hoje, numa conta só: o número da barra lateral, o topo da tela Revisões e a sessão usam as mesmas regras
// (dailyReviews/weeklyState em shared/domain/theory-reviews.ts).
import { dailyReviews, weeklyState } from '../../../shared/domain/theory-reviews.ts';
import { REVIEW_SESSION_MAX } from '../../../shared/domain/tutor.ts';
import { today, useActivePlan } from './plans.ts';
import { useDueCounts } from './practice.ts';
import { useTheoryReviews } from './theoryReviews.ts';
import { useTutorConcepts } from './tutor.ts';

// Estimativa de tempo, em minutos: revisão curta de um tema, questão errada refeita, flashcard, conceito da Aula guiada.
const MIN_THEME = 4, MIN_ERROR = 1.5, MIN_CARD = 0.5, MIN_CONCEPT = 1;

// Dia comum: até 3 temas; erros, flashcards e conceitos esperam a revisão da semana. No dia da semanal (ou depois,
// enquanto não for feita): tudo o que venceu. Sem semanal pela frente: até 5 temas e o resto também.
export function useReviewToday() {
  const active = useActivePlan();
  const planId = active.data?.plan.id;
  const reviews = useTheoryReviews(planId);
  const due = useDueCounts(planId);
  const conceptRows = useTutorConcepts(planId);
  const t0 = today();
  const weekly = weeklyState(active.data?.tasks ?? [], t0);
  const daily = dailyReviews(reviews.data ?? [], t0, weekly);
  const extras = daily.mode !== 'daily';
  const dueConcepts = (conceptRows.data ?? []).filter((c) => c.due_on && c.due_on <= t0).length;
  const errors = due.data?.errors ?? 0, cards = due.data?.cards ?? 0;
  const nErrors = extras ? errors : 0, nCards = extras ? cards : 0, nConcepts = extras ? dueConcepts : 0;
  const total = daily.themes.length + nErrors + nCards + nConcepts;
  const minutes = Math.max(1, Math.round(daily.themes.length * MIN_THEME + nErrors * MIN_ERROR + nCards * MIN_CARD + Math.min(nConcepts, REVIEW_SESSION_MAX) * MIN_CONCEPT));
  return {
    active, reviews, conceptRows, today: t0, ...daily, weekly: weekly.open, nextWeekly: weekly.next?.date ?? null,
    errors, cards, concepts: dueConcepts, nErrors, nCards, nConcepts, total, minutes,
  };
}
