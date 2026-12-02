// Questões no app (Edge Function "questions"): busca da sessão, correção no servidor e explicação da IA.
import type { HintStep } from '../../../shared/qbank/hints.ts';
import { supabase } from './supabase.ts';

export interface Question {
  qid: string; enunciado: string; tipo: string; dificuldade: number;
  alternativas: { letra: string; texto: string; imagens: string[] }[];
  textos: string[]; anexos: string[];
  prova: { banca: string; ano: number; orgao: string; cargo: string } | null;
  materia: string; assunto: string;
  fonte?: 'propria';                // banco próprio (apiQuestoes); sem o campo, Quest API
  mnemo?: 'yes' | 'no' | 'maybe';   // mnemônico já existe, foi descartado ou ainda não avaliado
  warmupOf?: string;                // aquecimento: questão da sessão anterior (a resposta conta para ela)
  fromSession?: string;             // questões da semana: tema de onde veio (a resposta conta para ele)
  prev?: { ok: boolean; at: string; n: number; hint?: boolean }; // já resolvida: última resposta, quando, quantas vezes e se usou dica
}
export interface Explanation { resumo: string; alternativas: { letra: string; comentario: string }[]; artigos: string[]; dica: string; fontes: string[]; geradoEm: string }
export interface NextResult { questions: Question[]; filter?: { materia: string | null; assuntos: string[]; how: string }; reason: 'sem-materia' | 'sem-assunto' | 'esgotado' | 'esgotado-dificeis' | 'demorou' | 'sem-erros' | 'fim-revisao' | 'sem-temas' | null; from?: string }

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('questions', { body });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg; } catch { /* sem JSON */ }
    throw new Error(msg);
  }
  return data as T;
}

// exclude: questões já mostradas (a revisão semanal tira delas os próximos erros).
// batch: tamanho previsto do lote quando se pede menos para abrir mais rápido (o aquecimento é dimensionado por ele).
// mixed: questões da semana na revisão semanal (cada pedido sorteia um tema); avoid: temas a evitar no sorteio.
export const nextQuestions = (taskId: string, count = 5, exclude: string[] = [], batch = count, mixed?: { avoid: string[] }) =>
  call<NextResult>({ action: 'next', taskId, count, exclude, batch, ...(mixed ? { mode: 'mixed', avoid: mixed.avoid } : {}) });

// Primeira busca da tarefa adiantada na tela Hoje (a próxima tarefa) e ao abrir a tela de estudo (a busca leva de 5 a
// 30 s): quando o estudante chega à aba Questões, ela já veio ou está a caminho. Vale uma vez e por 45 min, o bastante para
// a leitura da apostila antes das questões; falha ou sobra vencida cai na busca normal. Questão adiantada e não aberta
// fica no banco e é servida depois, sem novos créditos.
const PREFETCH_TTL_MS = 45 * 60_000;
const prefetched = new Map<string, { at: number; result: Promise<NextResult> }>();
export function prefetchQuestions(taskId: string): Promise<unknown> {
  const p = prefetched.get(taskId);
  if (p && Date.now() - p.at < PREFETCH_TTL_MS) return p.result.catch(() => {});
  const result = nextQuestions(taskId, 1, [], 5);
  result.catch(() => prefetched.delete(taskId));
  prefetched.set(taskId, { at: Date.now(), result });
  return result.catch(() => {});
}
// Todas as tarefas do dia, uma de cada vez (a primeira é a próxima). Além da questão guardada aqui, a primeira busca de cada
// sessão deixa no servidor o mapa de assuntos, a medição e a triagem: a busca de verdade, mais tarde, pula essa parte.
export async function prefetchDay(taskIds: string[]) {
  for (const id of taskIds) await prefetchQuestions(id);
}
export function takePrefetched(taskId: string): Promise<NextResult> | null {
  const p = prefetched.get(taskId);
  prefetched.delete(taskId);
  return p && Date.now() - p.at < PREFETCH_TTL_MS ? p.result : null;
}
// Resposta corrigida direto no banco (answer_question): uma ida e volta, sem passar pela Edge Function.
// sessionId: questão de aquecimento, que conta para a sessão anterior; na revisão semanal, o tema da questão da semana.
export async function answerQuestion(taskId: string | null, qid: string, chosen: string, context: 'plan' | 'free' | 'review' = 'plan', sessionId?: string) {
  const { data, error } = await supabase.rpc('answer_question', { p_qid: qid, p_chosen: chosen, p_task: taskId, p_context: context, ...(sessionId ? { p_session: sessionId } : {}) });
  if (error) throw new Error(error.message);
  return data as { correct: boolean; gabarito: string; hint?: number };
}
// taskId é opcional fora do cronograma (questões livres, revisão, simulado).
export const explainQuestion = (taskId: string | null, qid: string) => call<{ explanation: Explanation }>({ action: 'explain', ...(taskId ? { taskId } : {}), qid });

// Dica em graus (antes de responder): devolve os graus até `level` e quantos existem. O servidor registra o grau, que vai
// para a tentativa ao responder.
export type { HintStep };
export const requestHint = (taskId: string | null, qid: string, level: number) =>
  call<{ steps: HintStep[]; total: number }>({ action: 'hint', ...(taskId ? { taskId } : {}), qid, level });

// Questões de "certo ou errado" podem vir sem alternativas: o app oferece Certo/Errado.
export const optionsOf = (q: Question) => q.alternativas.length ? q.alternativas : [{ letra: 'C', texto: 'Certo', imagens: [] }, { letra: 'E', texto: 'Errado', imagens: [] }];
export const sameAnswer = (a: string, b: string) => a.trim().slice(0, 1).toUpperCase() === b.trim().slice(0, 1).toUpperCase();

export interface Mnemonic { id: string; concept: string; mnemonic: string; explanation: string; items: { chave: string; significado: string }[] }
// null = a IA avaliou que não cabe mnemônico para esta questão.
export const mnemonicFor = (taskId: string | null, qid: string) => call<{ mnemonic: Mnemonic | null }>({ action: 'mnemonic', ...(taskId ? { taskId } : {}), qid });

// Anotações pessoais por questão (RLS: só o dono lê e grava).
export async function loadNote(qid: string) {
  const { data } = await supabase.from('question_notes').select('note').eq('qid', qid).maybeSingle();
  return (data as { note: string } | null)?.note ?? '';
}
// planId liga a anotação ao concurso, mesmo em questão ainda não respondida (ela sai junto se ele for excluído).
export async function saveNote(qid: string, note: string, planId?: string) {
  const { data: u } = await supabase.auth.getUser();
  const { error } = note.trim()
    ? await supabase.from('question_notes').upsert({ owner_id: u.user?.id, qid, note: note.slice(0, 5000), updated_at: new Date().toISOString(), ...(planId ? { plan_id: planId } : {}) }, { onConflict: 'owner_id,qid' })
    : await supabase.from('question_notes').delete().eq('qid', qid);
  if (error) throw new Error(error.message);
}
