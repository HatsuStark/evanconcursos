// Edge Function "tutor": Aprender por Questões (aula guiada por perguntas da IA e revisão espaçada dos conceitos).
// As perguntas daqui são atividade didática: nada é gravado em question_attempts. POST:
//   {taskId} → 200 {lesson, lessonKey} se a aula do tema existe (com `parcial` enquanto a prática é escrita); senão
//     começa a gerar em segundo plano e responde 202 {pending}.
//   {taskId, poll:true} → como acima, sem começar nada; 502 se a geração falhou.
//   {action:'grade', subject, question, answer} → 200 {correta, comentario}; correção de resposta escrita.
//   {action:'review', planId, taskId?, keys?} → 200 {questions, concepts}; uma pergunta nova para cada conceito vencido (até 8);
//     com taskId (conceitos do tema) ou keys (conceitos soltos da matéria): até 3, sem olhar a data.
//   {action:'report', lessonKey, taskId, question, reason, note} → 200; tira a pergunta da aula e manda para a triagem.
//   {action:'practice', taskId, concepts} → 200 {groups}; questões reais já no banco do app que treinam cada conceito (as
//     que o estudante ainda não resolveu). Elas são resolvidas na tarefa e contam na meta de questões.
// A aula é reaproveitada entre sessões e estudantes com o mesmo tema, fontes e banca (tutor_lessons).
import type { z } from 'zod';
import { GeminiError, generateJson, type GeminiUsage } from '../../../shared/ai/gemini.ts';
import { hedged } from '../../../shared/ai/hedge.ts';
import { normalizeText } from '../../../shared/ai/notice.ts';
import { missingMark } from '../../../shared/ai/marks.ts';
import { lawKeys, topicKeys } from '../../../shared/ai/guide.ts';
import {
  applyVerdicts, cleanConcepts, cleanExample, cleanQuestions, TutorPractice, tutorPracticeJsonSchema, lessonUsable, TUTOR_GRADE_VERSION, TUTOR_PROMPT_VERSION, TUTOR_REVIEW_VERSION, tutorCacheKey, TutorGrade, tutorGradeJsonSchema, tutorGradePrompt,
  TUTOR_PICK_VERSION, TutorPicks, tutorPicksJsonSchema, tutorPickPrompt, PICKS_PER_CONCEPT,
  mergeDetails, TutorDetails, tutorDetailsJsonSchema, tutorDetailsPrompt, TutorSkeleton, tutorSkeletonJsonSchema, tutorSkeletonPrompt, TutorQuestions, tutorQuestionsJsonSchema, tutorQuestionsPrompt, tutorReviewPrompt, TutorVerdicts, tutorVerdictsJsonSchema, tutorVerifyPrompt,
  type TutorInput, type TutorPart,
} from '../../../shared/ai/tutor.ts';
import { dueConcepts, LETTERS, type Level, type TutorConcept, type TutorLesson, type TutorQuestion, type WorkedExample } from '../../../shared/domain/tutor.ts';
import { aiFor } from '../_shared/ai.ts';
import { adminClient, CORS, json, logUsage, requireUser } from '../_shared/http.ts';
import { loadLawSources } from '../_shared/law.ts';
import { plain, withStatus, type PublicQuestion } from '../_shared/qbank.ts';
import { materiaOf, type SessionFilter } from '../../../shared/qbank/map.ts';
import { lacksMark, lacksText } from '../../../shared/qbank/own.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

const STUCK_MS = 4 * 60 * 1000; // geração interrompida: libera nova tentativa
// A função é encerrada 150 s depois de começar (limite de relógio), com a geração em segundo plano junto e sem passar
// pelo catch: o job ficava "running" e o estudante esperava 4 minutos. Cada chamada à IA respeita este prazo, contado do
// início da requisição; estourado, a geração falha normalmente e guarda o roteiro para a próxima tentativa.
const BUDGET_MS = 135 * 1000;
const OUTLINE_REUSE_MS = 24 * 60 * 60 * 1000;
const REVIEW_CHUNK = 3; // conceitos por chamada na revisão espaçada
const THINKING = 'low' as const;
// O revisor raciocina mais: é ele quem segura gabarito errado e ambiguidade.
const VERIFY_THINKING = 'medium' as const;

type Auth = Exclude<Awaited<ReturnType<typeof requireUser>>, Response>;
type Admin = ReturnType<typeof adminClient>;

// Tudo o que define a aula de uma tarefa; null se a tarefa não tem sessão de conteúdo.
async function resolve(auth: Auth, admin: Admin, taskId: string) {
  const { data: task } = await auth.client.from('tasks').select('subject_id, session_id').eq('id', taskId).maybeSingle();
  if (!task?.session_id || !task.subject_id) return null;
  const [{ data: session }, { data: subject }] = await Promise.all([
    auth.client.from('study_sessions').select('title, topic_ids, law_refs').eq('id', task.session_id).single(),
    auth.client.from('notice_subjects').select('name, notice_id').eq('id', task.subject_id).single(),
  ]);
  if (!session || !subject) return null;
  const [{ data: notice }, { data: tt }, { data: map }] = await Promise.all([
    auth.client.from('notices').select('board, role_name').eq('id', subject.notice_id).single(),
    session.topic_ids?.length ? auth.client.from('notice_topics').select('id, text').in('id', session.topic_ids) : Promise.resolve({ data: [] as { id: string; text: string }[] }),
    admin.from('qbank_subject_maps').select('banca_tipo').eq('subject_id', task.subject_id).maybeSingle(),
  ]);
  const topics = (tt ?? []).sort((a, b) => session.topic_ids.indexOf(a.id) - session.topic_ids.indexOf(b.id)).map((t) => t.text);
  const { articles, extra, law } = await loadLawSources(admin, { title: session.title, topics, subject: subject.name, ownerId: auth.user.id, lawRefs: session.law_refs });
  const input: TutorInput = { banca: String(notice?.board ?? ''), cargo: String(notice?.role_name ?? ''), subject: subject.name, title: session.title, topics, law, format: String(map?.banca_tipo ?? '') };
  return { input, key: tutorCacheKey(input), articles, extra, noticeId: subject.notice_id as string };
}
type Ctx = NonNullable<Awaited<ReturnType<typeof resolve>>>;

const lastJob = async (admin: Admin, key: string) => (await admin.from('ai_jobs').select('status, started_at').eq('kind', 'tutor_lesson').eq('input->>cacheKey', key)
  .order('created_at', { ascending: false }).limit(1).maybeSingle()).data;
const isRunning = (job: { status: string; started_at: string | null } | null) => job?.status === 'running' && Date.now() - new Date(job.started_at ?? 0).getTime() < STUCK_MS;

// Trava a geração: o índice único de ai_jobs garante uma por aula. null se já há outra em andamento.
async function claim(admin: Admin, ownerId: string, ctx: Ctx) {
  await admin.from('ai_jobs').update({ status: 'failed', finished_at: new Date().toISOString(), error: 'Geração interrompida.' })
    .eq('kind', 'tutor_lesson').eq('status', 'running').eq('input->>cacheKey', ctx.key).lt('started_at', new Date(Date.now() - STUCK_MS).toISOString());
  const { data, error } = await admin.from('ai_jobs').insert({
    owner_id: ownerId, kind: 'tutor_lesson', status: 'running', started_at: new Date().toISOString(), input: { cacheKey: ctx.key, noticeId: ctx.noticeId },
  }).select('id').single();
  if (error?.code === '23505') return null;
  if (error) throw new Error(error.message);
  return data!.id as string;
}

function usageAcc() {
  let usage: GeminiUsage | null = null;
  return {
    add: (u: GeminiUsage | null | undefined) => { if (u) usage = usage ? { inputTokens: usage.inputTokens + u.inputTokens, outputTokens: usage.outputTokens + u.outputTokens, thinkingTokens: usage.thinkingTokens + u.thinkingTokens } : u; },
    get: () => usage,
  };
}

// Tempo que resta até o prazo; pouco demais para uma chamada à IA, falha já.
function remaining(deadline: number) {
  const left = deadline - Date.now();
  if (left < 8_000) throw new Error('Tempo esgotado ao preparar a aula.');
  return left;
}
// Pedido em dobro (shared/ai/hedge.ts) só nas chamadas pequenas (esqueleto, revisor, blocos da revisão): a mesma chamada
// ora volta em 7 s, ora em 70 s (2026-12-01), e a cópia é barata.
const HEDGE_SMALL_MS = 15_000, HEDGE_REVIEW_MS = 25_000;

// Raciocínio do revisor. Médio segura mais gabarito errado, mas custava 80 a 100 s por conferência (medido em
// 2026-12-01; baixo, 7 s com a mesma saída): fica para a prática, que chega com o estudante já estudando, e só com folga.
// No caminho até a primeira pergunta (diagnóstico, construção, reforço) e na revisão, baixo.
type Thinking = 'low' | 'medium';
const practiceThinking = (deadline: number): Thinking => (deadline - Date.now() > 70_000 ? VERIFY_THINKING : 'low');

// Conferência pelo revisor (IA), com uma nova tentativa. Sem conferência, as perguntas não são servidas. O exemplo
// resolvido, quando há, é conferido junto (id "ex"); reprovado, a aula segue sem ele.
async function verify(ai: { model: string; apiKey: string }, acc: ReturnType<typeof usageAcc>, input: TutorInput, qs: TutorQuestion[], example: WorkedExample | null, deadline: number, thinking: Thinking = 'low') {
  if (!qs.length) return { qs, example: null };
  let last: unknown;
  for (let i = 0; i < 2; i++) {
    // Segunda tentativa só com folga: sem ela, a falha sai antes do encerramento da função.
    if (i > 0 && deadline - Date.now() < 30_000) break;
    try {
      const prompt = tutorVerifyPrompt(input, qs, example);
      const r = await hedged(() => generateJson({ ...ai, schema: TutorVerdicts, jsonSchema: tutorVerdictsJsonSchema(), temperature: 0, thinkingLevel: thinking, timeoutMs: remaining(deadline), parts: [{ text: prompt }] })
        .then((x) => { acc.add(x.usage); return x; }), thinking === 'low' ? HEDGE_SMALL_MS : HEDGE_SMALL_MS * 3);
      const out = applyVerdicts(qs, r.data);
      const rejected = r.data.avaliacoes.filter((a) => !a.aprovada);
      if (rejected.length) console.log('tutor: reprovadas', rejected.map((a) => `${a.id}: ${a.motivo}`).join(' | '));
      return { qs: out, example: example && !rejected.some((a) => a.id === 'ex') ? example : null };
    } catch (e) {
      if (e instanceof GeminiError) acc.add(e.usage);
      last = e;
    }
  }
  throw last;
}

// Roteiro de uma tentativa recente que não terminou (mesma aula): a próxima começa dele, sem refazer essa etapa.
async function savedOutline(admin: Admin, key: string) {
  const { data } = await admin.from('ai_jobs').select('result').eq('kind', 'tutor_lesson').eq('status', 'failed').eq('input->>cacheKey', key)
    .gt('created_at', new Date(Date.now() - OUTLINE_REUSE_MS).toISOString()).not('result->outline', 'is', null)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  const o = (data?.result as { outline?: Pick<TutorLesson, 'titulo' | 'conceitos'> } | null)?.outline;
  return o && Array.isArray(o.conceitos) && o.conceitos.length >= 2 ? o : null;
}

// Geração em paralelo, para a primeira pergunta chegar cedo: esqueleto do roteiro (segundos) → ao mesmo tempo o material
// dos conceitos, diagnóstico e construção, reforço e prática. A aula é gravada quando material e construção estão
// conferidos; o reforço e a prática entram na mesma aula conforme ficam prontos (a tela acompanha as versões parciais).
async function generate(admin: Admin, ownerId: string, jobId: string, ctx: Ctx, deadline: number) {
  const ai = aiFor('tutor'), started = Date.now(), acc = usageAcc();
  const { input, key } = ctx;
  const ask = <T,>(schema: z.ZodType<T>, jsonSchema: unknown, text: string) =>
    Promise.resolve().then(() => generateJson({ ...ai, schema, jsonSchema, temperature: 0.4, thinkingLevel: THINKING, timeoutMs: remaining(deadline), parts: [{ text }] }))
      .then((r) => { acc.add(r.usage); return r.data; })
      .catch((e) => { if (e instanceof GeminiError) acc.add(e.usage); throw e; });
  const save = async (content: TutorLesson) => {
    const { error } = await admin.from('tutor_lessons').upsert({
      cache_key: key, subject_key: normalizeText(input.subject), banca: normalizeText(input.banca), title: input.title, topic_keys: topicKeys(input.topics),
      sources: lawKeys(input.law), content, model: ai.model, prompt_version: TUTOR_PROMPT_VERSION, created_at: new Date().toISOString(),
    }, { onConflict: 'cache_key' });
    if (error) throw new Error(error.message);
  };
  const clean = { provided: ctx.articles, subject: input.subject, extra: ctx.extra };
  let roteiro: Pick<TutorLesson, 'titulo' | 'conceitos'> | null = null;
  try {
    roteiro = await savedOutline(admin, key);
    let skeleton: TutorSkeleton, full: Promise<Pick<TutorLesson, 'titulo' | 'conceitos'>>;
    if (roteiro) {
      skeleton = roteiro;
      full = Promise.resolve(roteiro);
    } else {
      const sk = await hedged(() => ask(TutorSkeleton, tutorSkeletonJsonSchema(), tutorSkeletonPrompt(input)), HEDGE_SMALL_MS);
      const seen = new Set<string>();
      const sk2: TutorSkeleton = { titulo: sk.titulo, conceitos: sk.conceitos.filter((c) => c.id && c.nome.trim() && !seen.has(c.id) && seen.add(c.id)).slice(0, 8) };
      if (sk2.conceitos.length < 2) throw new Error('Roteiro sem conceitos suficientes.');
      skeleton = sk2;
      full = ask(TutorDetails, tutorDetailsJsonSchema(), tutorDetailsPrompt(input, sk2)).catch((e) => { console.error('tutor material:', e); return null; }).then((d) => {
        const merged = mergeDetails(sk2, d);
        if (!merged) throw new Error('Roteiro sem explicações.');
        const conceitos = cleanConcepts(merged.conceitos, clean);
        if (conceitos.length < 2) throw new Error('Roteiro sem conceitos suficientes.');
        return (roteiro = { titulo: merged.titulo, conceitos });
      });
    }
    const ids = skeleton.conceitos;
    const part = async (p: TutorPart, thinking: () => Thinking) => {
      const r: { questoes: unknown[]; exemplo?: WorkedExample } = p === 'pratica'
        ? await ask(TutorPractice, tutorPracticeJsonSchema(), tutorQuestionsPrompt(input, skeleton, p))
        : await ask(TutorQuestions, tutorQuestionsJsonSchema(), tutorQuestionsPrompt(input, skeleton, p));
      const { kept, dropped } = cleanQuestions(r.questoes as TutorQuestion[], { ...clean, concepts: ids });
      if (dropped.length) console.log(`tutor ${p}: descartadas`, dropped.map((d) => `${d.id}: ${d.motivo}`).join(' | '));
      return await verify(ai, acc, input, kept, cleanExample(r.exemplo, { ...clean, concepts: ids }), deadline, thinking());
    };
    const reforco = part('reforco', () => 'low'), pratica = part('pratica', () => practiceThinking(deadline));
    reforco.catch(() => {}); pratica.catch(() => {}); // tratadas nos awaits abaixo
    const [plan, inicio] = await Promise.all([full, part('construcao', () => 'low')]);
    let questoes = inicio.qs;
    if (!lessonUsable({ conceitos: plan.conceitos, questoes })) throw new Error('Perguntas de construção insuficientes depois da conferência.');
    await save({ ...plan, questoes, parcial: true });
    // Reforço é opcional (só aparece para quem erra a construção): falhou, a aula segue sem ele.
    // Sem embaralhar de novo: as alternativas já gravadas podem estar na tela.
    const rf = await reforco.catch((e) => { console.error('tutor reforço:', e); return null; });
    if (rf?.qs.length) {
      questoes = cleanQuestions([...questoes, ...rf.qs], { ...clean, concepts: plan.conceitos, shuffle: false }).kept;
      await save({ ...plan, questoes, parcial: true });
    }
    const { qs: rest, example } = await pratica;
    // Repetidas entre as partes: fica a primeira (as do início já podem estar na tela).
    const all = cleanQuestions([...questoes, ...rest], { ...clean, concepts: plan.conceitos, shuffle: false }).kept;
    await save({ ...plan, questoes: all, exemplo: example });
    await admin.from('ai_jobs').update({ status: 'succeeded', finished_at: new Date().toISOString(), result: { questions: all.length } }).eq('id', jobId);
    await logUsage(admin, { ownerId, jobId, operation: 'tutor_lesson', model: ai.model, promptVersion: TUTOR_PROMPT_VERSION, usage: acc.get(), latencyMs: Date.now() - started, status: 'ok' });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Aula parcial que não se completou não fica no cache: a próxima tentativa refaz tudo. Quem já está no meio dela
    // continua, pois a sessão guarda a sua cópia.
    await admin.from('tutor_lessons').delete().eq('cache_key', key).eq('content->>parcial', 'true');
    await admin.from('ai_jobs').update({ status: 'failed', finished_at: new Date().toISOString(), error: message.slice(0, 1000), ...(roteiro ? { result: { outline: roteiro } } : {}) }).eq('id', jobId);
    await logUsage(admin, { ownerId, jobId, operation: 'tutor_lesson', model: ai.model, promptVersion: TUTOR_PROMPT_VERSION, usage: acc.get(), latencyMs: Date.now() - started, status: 'error', error: message }).catch(() => {});
  }
}

// Aula servida sem as perguntas reportadas e sem as que falam em termo destacado sem marcá-lo (aulas gravadas antes
// da conferência).
const served = (row: { content: TutorLesson; blocked: string[] | null }): TutorLesson => {
  const blocked = new Set(row.blocked ?? []);
  return { ...row.content, questoes: row.content.questoes.filter((q) => !blocked.has(q.id) && !missingMark(q.enunciado)) };
};

async function lesson(auth: Auth, admin: Admin, body: { taskId?: unknown; poll?: unknown }) {
  const deadline = Date.now() + BUDGET_MS;
  const ctx = await resolve(auth, admin, String(body.taskId ?? ''));
  if (!ctx) return json(400, { error: 'O Aprender por Questões funciona nas tarefas com conteúdo do edital.' });
  const { data: row } = await admin.from('tutor_lessons').select('content, blocked').eq('cache_key', ctx.key).maybeSingle();
  const running = isRunning(await lastJob(admin, ctx.key));
  if (row && (!row.content?.parcial || running)) return json(200, { lesson: served(row as { content: TutorLesson; blocked: string[] }), lessonKey: ctx.key });
  if (body.poll) {
    if (!running) return json(502, { error: 'Não foi possível preparar a aula agora. Tente de novo em instantes.' });
    return json(202, { pending: true });
  }
  const jobId = await claim(admin, auth.user.id, ctx);
  if (jobId) EdgeRuntime.waitUntil(generate(admin, auth.user.id, jobId, ctx, deadline));
  return json(202, { pending: true });
}

async function grade(auth: Auth, admin: Admin, body: Record<string, unknown>) {
  const q = (body.question ?? {}) as Partial<TutorQuestion>;
  const answer = String(body.answer ?? '').trim();
  if (!answer || !q.enunciado || !q.gabarito) return json(400, { error: 'Resposta incompleta.' });
  const ai = aiFor('tutor'), started = Date.now();
  try {
    const r = await generateJson({ ...ai, schema: TutorGrade, jsonSchema: tutorGradeJsonSchema(), temperature: 0, thinkingLevel: THINKING, timeoutMs: 25_000,
      parts: [{ text: tutorGradePrompt({ subject: String(body.subject ?? ''), enunciado: String(q.enunciado), gabarito: String(q.gabarito), aceitas: (q.aceitas ?? []).map(String), explicacao: String(q.explicacao ?? ''), resposta: answer }) }] });
    await logUsage(admin, { ownerId: auth.user.id, operation: 'tutor_grade', model: ai.model, promptVersion: TUTOR_GRADE_VERSION, usage: r.usage, latencyMs: Date.now() - started, status: 'ok' });
    return json(200, r.data);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await logUsage(admin, { ownerId: auth.user.id, operation: 'tutor_grade', model: ai.model, promptVersion: TUTOR_GRADE_VERSION, usage: err instanceof GeminiError ? err.usage : null, latencyMs: Date.now() - started, status: 'error', error: message }).catch(() => {});
    return json(502, { error: 'Não foi possível corrigir agora.', detail: message.slice(0, 300) });
  }
}

interface ConceptRow { concept_key: string; name: string; essence: string; base: string; context: { subject?: string; banca?: string } | null; level: Level; lapses: number; due_on: string | null; recent: string[] }

// taskId: os conceitos da aula daquele tema (até THEME_CONCEPTS, os que pedem mais atenção), sem olhar a data: é a
// revisão do tema na tela Revisões, que o estudante faz quando quiser. keys: os conceitos soltos de uma matéria (sem tema
// com revisão), no fim da revisão dela; mesmas regras.
const THEME_CONCEPTS = 3;
async function review(auth: Auth, admin: Admin, planId: string, taskId: string | null = null, keys: string[] = []) {
  const today = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10); // dia de Brasília
  const scoped = !!taskId || keys.length > 0;
  let query = auth.client.from('tutor_concepts').select('concept_key, name, essence, base, context, level, lapses, due_on, recent').eq('plan_id', planId);
  query = taskId ? query.eq('task_id', taskId).not('due_on', 'is', null)
    : keys.length ? query.in('concept_key', keys).not('due_on', 'is', null) : query.lte('due_on', today);
  const { data: rows, error } = await query.limit(500);
  if (error) throw new Error(error.message);
  const due = scoped ? dueConcepts((rows ?? []) as ConceptRow[], '9999-12-31', THEME_CONCEPTS) : dueConcepts((rows ?? []) as ConceptRow[], today);
  if (!due.length) return json(200, { questions: [], concepts: [] });
  const subject = due[0]!.context?.subject ?? '';
  // Lei seca dos dispositivos que fundamentam os conceitos (os mesmos trechos que a aula usou).
  const bases = [...new Set(due.map((c) => c.base).filter(Boolean))];
  const sources = bases.length ? await loadLawSources(admin, { title: bases.join('; '), topics: [], subject, ownerId: auth.user.id }).catch(() => null) : null;
  const ids = due.map((_, i) => `k${i + 1}`);
  const concepts: TutorConcept[] = due.map((c, i) => ({ id: ids[i]!, nome: c.name, essencial: c.essence, explicacao: c.essence, outro_jeito: '', base: c.base }));
  const ai = aiFor('tutor'), started = Date.now(), acc = usageAcc();
  const input: TutorInput = { banca: due[0]!.context?.banca ?? '', cargo: '', subject, title: 'Revisão espaçada', topics: [], law: sources?.law ?? [], format: '' };
  const deadline = started + BUDGET_MS;
  // Em blocos de até REVIEW_CHUNK conceitos, pedidos e conferidos em paralelo: a espera é a do bloco mais lento, não a
  // de todos em série (8 conceitos numa chamada só passavam de 1 minuto). Bloco que falha só tira os conceitos dele.
  const chunk = async (from: number) => {
    const part = due.slice(from, from + REVIEW_CHUNK), partIds = ids.slice(from, from + REVIEW_CHUNK);
    const prompt = tutorReviewPrompt(part.map((c, i) => ({ id: partIds[i]!, nome: c.name, essencial: c.essence, base: c.base, subject: c.context?.subject ?? '', banca: c.context?.banca ?? '', recent: c.recent ?? [], level: c.level })), input.law);
    const r = await hedged(() => generateJson({ ...ai, schema: TutorQuestions, jsonSchema: tutorQuestionsJsonSchema(), temperature: 0.5, thinkingLevel: THINKING, timeoutMs: remaining(deadline), parts: [{ text: prompt }] })
      .then((x) => { acc.add(x.usage); return x; }, (e) => { if (e instanceof GeminiError) acc.add(e.usage); throw e; }), HEDGE_REVIEW_MS);
    const recent = part.flatMap((c, i) => (c.recent ?? []).map((enunciado, j) => ({ id: `old${from + i}-${j}`, enunciado }) as TutorQuestion));
    const { kept } = cleanQuestions((r.data.questoes as TutorQuestion[]).map((q) => ({ ...q, etapa: 'revisao' as const })), { concepts, provided: sources?.articles ?? [], subject, extra: sources?.extra ?? [], existing: recent });
    // Uma por conceito: a primeira que passou.
    const one = partIds.flatMap((id) => kept.filter((q) => q.conceito === id).slice(0, 1));
    return (await verify(ai, acc, input, one, null, deadline)).qs;
  };
  try {
    const results = await Promise.allSettled(Array.from({ length: Math.ceil(due.length / REVIEW_CHUNK) }, (_, k) => chunk(k * REVIEW_CHUNK)));
    const failed = results.filter((x): x is PromiseRejectedResult => x.status === 'rejected');
    if (failed.length === results.length) throw failed[0]!.reason;
    for (const f of failed) console.error('tutor revisão (bloco):', f.reason);
    const verified = results.flatMap((x) => (x.status === 'fulfilled' ? x.value : []));
    await logUsage(admin, { ownerId: auth.user.id, operation: 'tutor_review', model: ai.model, promptVersion: TUTOR_REVIEW_VERSION, usage: acc.get(), latencyMs: Date.now() - started, status: 'ok' });
    const keyOf = new Map(ids.map((id, i) => [id, due[i]!.concept_key]));
    return json(200, {
      questions: verified.map((q, i) => ({ ...q, id: `v${i + 1}`, conceito: keyOf.get(q.conceito)! })),
      concepts: due.map((c) => ({ id: c.concept_key, nome: c.name, essencial: c.essence, explicacao: c.essence, outro_jeito: '', base: c.base })),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await logUsage(admin, { ownerId: auth.user.id, operation: 'tutor_review', model: ai.model, promptVersion: TUTOR_REVIEW_VERSION, usage: acc.get(), latencyMs: Date.now() - started, status: 'error', error: message }).catch(() => {});
    return json(502, { error: 'Não foi possível preparar a revisão agora. Tente de novo em instantes.', detail: message.slice(0, 300) });
  }
}

// Candidatas: as questões do banco do app (compradas da Quest API ou próprias) nos assuntos da sessão, ainda não
// resolvidas pelo estudante, da banca do concurso primeiro. Sem questões guardadas (a sessão nunca buscou questões),
// não há o que ligar: a tela fica com o atalho para a aba Questões.
const PRACTICE_CANDIDATES = 60, PRACTICE_TEXT_MAX = 420;
async function practice(auth: Auth, admin: Admin, body: Record<string, unknown>) {
  const concepts = (Array.isArray(body.concepts) ? body.concepts : []).slice(0, 8).map((c: { id?: unknown; nome?: unknown; essencial?: unknown }, i: number) =>
    ({ key: String(c.id ?? ''), id: `k${i + 1}`, nome: String(c.nome ?? '').slice(0, 200), essencial: String(c.essencial ?? '').slice(0, 600) })).filter((c) => c.key && c.nome);
  const { data: task } = await auth.client.from('tasks').select('session_id, subject_id').eq('id', String(body.taskId ?? '')).maybeSingle();
  if (!concepts.length || !task?.session_id) return json(200, { groups: [] });
  const [{ data: m }, { data: subject }] = await Promise.all([
    admin.from('qbank_session_maps').select('materia, assuntos, materia_of').eq('session_id', task.session_id).maybeSingle(),
    task.subject_id ? auth.client.from('notice_subjects').select('notice_id').eq('id', task.subject_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const filter: SessionFilter | null = m ? { materia: m.materia, assuntos: m.assuntos ?? [], how: '', materiaOf: m.materia_of } : null;
  if (!filter?.materia || !filter.assuntos.length) return json(200, { groups: [] });
  const { data: notice } = subject?.notice_id ? await auth.client.from('notices').select('board').eq('id', subject.notice_id).maybeSingle() : { data: null };
  const materias = [...new Set(filter.assuntos.map((a) => materiaOf(filter, a)!).filter(Boolean))];
  const { data: rows } = await admin.from('qbank_questions').select('qid, payload').in('materia', materias).in('assunto', filter.assuntos).not('qid', 'like', 'ia-%').limit(400);
  // Sem o texto citado ou sem o termo destacado marcado, a questão não tem como ser respondida.
  const all = (rows ?? []).map((r) => r.payload as PublicQuestion).filter((q) => q?.qid && q.enunciado && !lacksText(q) && !lacksMark(q));
  const { data: done } = all.length ? await admin.from('question_attempts').select('qid').eq('owner_id', auth.user.id).in('qid', all.map((q) => q.qid)).limit(2000) : { data: [] };
  const answered = new Set((done ?? []).map((d) => d.qid as string));
  const board = normalizeText(String(notice?.board ?? ''));
  const candidates = all.filter((q) => !answered.has(q.qid))
    .sort((a, b) => Number(!!board && normalizeText(b.prova?.banca ?? '') === board) - Number(!!board && normalizeText(a.prova?.banca ?? '') === board) || (b.prova?.ano ?? 0) - (a.prova?.ano ?? 0))
    .slice(0, PRACTICE_CANDIDATES);
  if (!candidates.length) return json(200, { groups: [] });
  const ids = new Map(candidates.map((q, i) => [`q${i + 1}`, q]));
  const text = (q: PublicQuestion) => `${plain(q.enunciado)} ${q.alternativas.map((a) => `${a.letra}) ${plain(a.texto)}`).join(' ')}`.replace(/\s+/g, ' ').slice(0, PRACTICE_TEXT_MAX);
  const ai = aiFor('tutor'), started = Date.now();
  try {
    const r = await generateJson({ ...ai, schema: TutorPicks, jsonSchema: tutorPicksJsonSchema(), temperature: 0, thinkingLevel: THINKING, timeoutMs: 60_000,
      parts: [{ text: tutorPickPrompt(concepts, [...ids].map(([id, q]) => ({ id, text: text(q) }))) }] });
    await logUsage(admin, { ownerId: auth.user.id, operation: 'tutor_practice', model: ai.model, promptVersion: TUTOR_PICK_VERSION, usage: r.usage, latencyMs: Date.now() - started, status: 'ok' });
    const used = new Set<string>();
    const groups = [];
    for (const c of concepts) {
      const picked = (r.data.escolhas.find((e) => e.conceito === c.id)?.questoes ?? []).filter((id) => ids.has(id) && !used.has(id)).slice(0, PICKS_PER_CONCEPT);
      picked.forEach((id) => used.add(id));
      if (picked.length) groups.push({ conceito: c.key, questions: await withStatus(admin, auth.user.id, picked.map((id) => ids.get(id)!)) });
    }
    return json(200, { groups });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await logUsage(admin, { ownerId: auth.user.id, operation: 'tutor_practice', model: ai.model, promptVersion: TUTOR_PICK_VERSION, usage: err instanceof GeminiError ? err.usage : null, latencyMs: Date.now() - started, status: 'error', error: message }).catch(() => {});
    return json(502, { error: 'Não foi possível escolher as questões agora.', detail: message.slice(0, 300) });
  }
}

const REASONS: Record<string, string> = { gabarito: 'Gabarito errado ou discutível', enunciado: 'Enunciado confuso ou com erro', fora: 'Fora do tema', outro: 'Outro problema' };

// Contestação: a pergunta sai da aula para todos (até a triagem) e o relato entra na fila de /relatos.
async function report(auth: Auth, admin: Admin, body: Record<string, unknown>) {
  const q = (body.question ?? {}) as Partial<TutorQuestion>;
  const reason = REASONS[String(body.reason ?? '')] ?? REASONS.outro!;
  const note = String(body.note ?? '').slice(0, 1500);
  const key = String(body.lessonKey ?? '');
  if (!q.id || !q.enunciado) return json(400, { error: 'Pergunta não informada.' });
  if (key) {
    const { data: row } = await admin.from('tutor_lessons').select('blocked').eq('cache_key', key).maybeSingle();
    if (row && !(row.blocked ?? []).includes(q.id)) await admin.from('tutor_lessons').update({ blocked: [...(row.blocked ?? []), q.id] }).eq('cache_key', key);
  }
  const answer = q.formato === 'multipla' ? `${q.gabarito}) ${q.alternativas?.[LETTERS.indexOf(String(q.gabarito))] ?? ''}` : q.formato === 'ordenacao' ? (q.alternativas ?? []).join(' → ') : String(q.gabarito ?? '');
  const message = [
    `[Aprender por Questões] ${reason}`,
    key ? `Aula: ${key} · pergunta ${q.id}` : `Revisão · pergunta ${q.id}`,
    `Pergunta: ${q.enunciado}`,
    ...(q.formato === 'multipla' ? (q.alternativas ?? []).map((a, i) => `${LETTERS[i]}) ${a}`) : []),
    `Gabarito: ${answer}`,
    `Explicação: ${q.explicacao ?? ''}`,
    note ? `Comentário do estudante: ${note}` : '',
  ].filter(Boolean).join('\n').slice(0, 4000);
  const { error } = await admin.from('feedback').insert({ owner_id: auth.user.id, email: auth.user.email, kind: 'bug', message, page: body.taskId ? `/estudo/${String(body.taskId)}` : '/aprender/revisao' });
  if (error) throw new Error(error.message);
  return json(200, { ok: true });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Método não permitido.' });
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const auth = await requireUser(req, { ai: body.action !== 'report' });
  if (auth instanceof Response) return auth;
  const admin = adminClient();
  try {
    if (body.action === 'grade') return await grade(auth, admin, body);
    if (body.action === 'review') {
      const keys = Array.isArray(body.keys) ? body.keys.map((k: unknown) => String(k).slice(0, 160)).slice(0, 20) : [];
      return await review(auth, admin, String(body.planId ?? ''), body.taskId ? String(body.taskId) : null, keys);
    }
    if (body.action === 'report') return await report(auth, admin, body);
    if (body.action === 'practice') return await practice(auth, admin, body);
    return await lesson(auth, admin, body);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return json(502, { error: 'Não foi possível concluir agora.', detail: message.slice(0, 300) });
  }
});
