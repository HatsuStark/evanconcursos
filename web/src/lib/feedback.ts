// Relatos de bug/sugestão (Edge Function "feedback"). Listar e triar é só para admin (ADMIN_EMAILS no servidor).
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { supabase } from './supabase.ts';

export type FeedbackStatus = 'novo' | 'resolvido' | 'descartado';
export interface FeedbackItem {
  id: string; email: string | null; kind: 'bug' | 'sugestao' | 'outro' | 'questao'; message: string; page: string | null; user_agent: string | null;
  emailed: boolean; status: FeedbackStatus; admin_note: string | null; created_at: string; resolved_at: string | null;
  qid: string | null; reason: QuestionReportReason | null; answered: boolean | null;
}

// Erro numa questão, relatado antes ou depois de responder.
export type QuestionReportReason = 'gabarito' | 'enunciado' | 'alternativas' | 'desatualizada' | 'fora_tema' | 'exibicao' | 'outro';
export const REPORT_REASONS: { key: QuestionReportReason; label: string; afterOnly?: true }[] = [
  { key: 'enunciado', label: 'Erro no enunciado' }, { key: 'alternativas', label: 'Alternativas com problema' },
  { key: 'exibicao', label: 'Texto, imagem ou formatação com problema' }, { key: 'fora_tema', label: 'Fora do tema da aula' },
  { key: 'desatualizada', label: 'Desatualizada (a lei mudou)' }, { key: 'gabarito', label: 'Gabarito errado', afterOnly: true }, { key: 'outro', label: 'Outro' },
];

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('feedback', { body });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg; } catch { /* sem JSON */ }
    throw new Error(msg);
  }
  return data as T;
}

export const sendFeedback = (kind: FeedbackItem['kind'], message: string) =>
  invoke<{ ok: true }>({ kind, message, page: location.pathname + location.search, userAgent: navigator.userAgent });

export const sendQuestionReport = (qid: string, reason: QuestionReportReason, message: string, answered: boolean) =>
  invoke<{ ok: true }>({ kind: 'questao', qid, reason, message, answered, page: location.pathname + location.search, userAgent: navigator.userAgent });

// Questões que o próprio estudante relatou: saem da meta de questões (tarefa, dia e semana), como em study_activity.
export const useReportedQids = () => useQuery({
  queryKey: ['reported-qids'],
  queryFn: async () => {
    const { data, error } = await supabase.rpc('my_reported_qids');
    if (error) throw error;
    return new Set((data as string[] | null) ?? []);
  },
  staleTime: 5 * 60_000,
});

// Depois de relatar: a questão sai da meta na hora, e as questões do dia e da semana são contadas de novo.
export function markReported(qc: QueryClient, qid: string) {
  qc.setQueryData<Set<string>>(['reported-qids'], (old) => new Set([...(old ?? []), qid]));
  void qc.invalidateQueries({ queryKey: ['study-activity'] });
}

// Quem não é admin recebe 403: a query falha sem repetir, e a tela de Conta esconde o atalho.
export const useFeedbackList = () => useQuery({
  queryKey: ['feedback-admin'],
  queryFn: () => invoke<{ items: FeedbackItem[] }>({ action: 'list' }).then((r) => r.items),
  retry: false, staleTime: 60_000,
});

export const updateFeedback = (id: string, patch: { status?: FeedbackStatus; note?: string }) => invoke<{ ok: true }>({ action: 'update', id, ...patch });
