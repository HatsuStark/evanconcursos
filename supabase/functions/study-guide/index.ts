// Edge Function "study-guide": apostila da sessão gerada pela IA, baseada só no conteúdo do edital e nos
// artigos oficiais da lei seca, sempre em segundo plano (o texto aparece em cerca de 30 s; não depende da tela aberta). POST:
//   {taskId, depth:'completa'|'revisao'|'aprofundamento'} → 200 {guide} se já existe; senão começa a gerar e responde 202 {pending}.
//   {taskId, depth, poll:true} → como acima, mas não começa nada: 502 se a geração falhou.
//   {action:'prepare', planId} → 202; prepara as apostilas completas das próximas sessões (ver PREPARE_*).
//   {action:'pente', taskId} → 200 {items}; o que memorizar e as pegadinhas das sessões já estudadas da matéria (só leitura).
//   {action:'tf', guideId} → 200 {items}; certo ou errado da revisão da semana, gerado uma vez por revisão curta.
//   {action:'library', planId} → 200 {themes}; Acervo: mapa mental, mnemônicos e gatilhos dos temas já estudados (só leitura).
//   {action:'library_prepare', taskIds} → 202; gera as revisões curtas que faltam no Acervo (até LIBRARY_PREPARE_MAX).
//   {action:'more_mnemonics', guideId} → 200 {items}; mnemônicos novos do tema, gerados uma vez por apostila.
// Reaproveita apostilas idênticas (mesmo tema, fontes e profundidade) entre sessões e estudantes.
// Não há "gerar de novo" pelo estudante (economia de créditos): uma apostila existente é sempre reaproveitada.
import { GeminiError, generateJson, type GeminiUsage } from '../../../shared/ai/gemini.ts';
import type { z } from 'zod';
import { applyBoardEvidence, BOARD_SAMPLE_MAX, CASES_TAG, MAX_STUDIED, studiedNote, TONE_TAG, boardSample, Guide, guideCacheKey, GuideExtras, guideExtrasJsonSchema, GuideOutline, guideOutlineJsonSchema, GuideSections, guideSectionsJsonSchema, guideStage, mergeReviewHalves, reviewHalfJsonSchema, ReviewHalves, reviewStage, sectionGroups, textFromOutline, guidePracticeJsonSchema, GuidePractice, GuideText, guideTextJsonSchema, guideVersion, guidePrompt, mergeGuide, partialGuide, lawKeys, topicKeys, trimReview, unlistedLaws, verifyGuide, guideCitationText, type BoardQuestion, type GuideDepth } from '../../../shared/ai/guide.ts';
import { applyCheck, CHECK_PROMPT_VERSION, checkItems, checkPrompt, GuideCheck, guideCheckJsonSchema } from '../../../shared/ai/guide-check.ts';
import { normalizeText } from '../../../shared/ai/notice.ts';
import { cleanMnemonics, MNEMO_MORE_VERSION, MoreMnemonics, moreMnemonicsJsonSchema, moreMnemonicsPrompt, type MnemonicItem, type MnemoSheet } from '../../../shared/ai/more-mnemonics.ts';
import { cleanTrueFalse, TF_PROMPT_VERSION, TrueFalse, trueFalseJsonSchema, trueFalsePrompt, type TfSheet, type TrueFalseItem } from '../../../shared/ai/true-false.ts';
import { mergeRelated, outsideRefs, RELATED_PROMPT_VERSION, RelatedVerdicts, relatedJsonSchema, relatedPrompt, type RelatedArticle } from '../../../shared/ai/related.ts';
import { QuestClient } from '../../../shared/qbank/client.ts';
import { materiaOf, measureIncidence, QMAP_PROMPT_VERSION } from '../../../shared/qbank/map.ts';
import { aiFor } from '../_shared/ai.ts';
import { adminClient, CORS, json, logUsage, requireUser } from '../_shared/http.ts';
import { ensureHot } from '../_shared/hot.ts';
import { hotGuideNote } from '../../../shared/ai/hot.ts';
import { lawByKey } from '../../../shared/legal/registry.ts';
import { findGuide, resolve, type GuideContext } from '../_shared/guides.ts';
import { cacheQuestions, ensureSessionMap, ensureSubjectMap, mapDeps, plain, publicQuestion, type PublicQuestion } from '../_shared/qbank.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

const STUCK_MS = 3 * 60 * 1000; // geração interrompida: libera nova tentativa
// Raciocínio baixo na completa e no aprofundamento: o tempo é quase todo de escrita, e o raciocínio padrão chegava a
// 3.700 tokens sem ganho visível no texto (evals/guide-run.ts, 2026-11-04).
const GUIDE_THINKING = 'low' as const;
// A função é encerrada 150 s depois de começar, com o trabalho em segundo plano junto e sem passar pelo catch. Duas
// apostilas em sequência numa chamada (uma leva 40 a 70 s, mais os artigos relacionados) estouravam esse limite: a
// segunda ficava "running" e gravada pela metade, sem prática, e era servida assim a todos com o mesmo tema. Agora é uma
// por chamada, e cada chamada à IA respeita o prazo, contado do início da requisição.
// Horizonte de hoje e amanhã (eram 3 dias): preparar mais longe não adianta nada (amanhã o app prepara o dia seguinte) e
// arrisca o cronograma mudar antes. Só para quem está estudando (tarefa concluída ou questão respondida nos últimos
// PREPARE_ACTIVE_DAYS, ou cronograma novo): das 85 apostilas preparadas até 28/11/2026, 40% foram de sessões que venceram
// sem ser estudadas, de quem abriu o app e parou de estudar.
const PREPARE_DAYS = 1, PREPARE_MAX = 1, PREPARE_ACTIVE_DAYS = 3;
const BUDGET_MS = 135 * 1000;
// Artigos relacionados depois da apostila só com esta folga; sem ela, ficam para quando o estudante abrir a apostila.
const RELATED_MIN_MS = 50 * 1000;
// Conferência da apostila pronta (guide-check.ts) só com esta folga; o estudante já vê a apostila enquanto ela roda.
const CHECK_MIN_MS = 30 * 1000, CHECK_MAX_MS = 60 * 1000;
const PREPARE_RETRY_MS = 24 * 3600 * 1000; // apostila que falhou não gasta de novo sem o estudante pedir

type Auth = Exclude<Awaited<ReturnType<typeof requireUser>>, Response>;
type Admin = ReturnType<typeof adminClient>;


const lastJob = async (admin: Admin, key: string) => (await admin.from('ai_jobs').select('status, started_at').eq('kind', 'study_guide').eq('input->>cacheKey', key)
  .order('created_at', { ascending: false }).limit(1).maybeSingle()).data;
const isRunning = (job: { status: string; started_at: string | null } | null) => job?.status === 'running' && Date.now() - new Date(job.started_at ?? 0).getTime() < STUCK_MS;

// Trava a geração: o índice único de ai_jobs garante uma por apostila. null se já há outra em andamento.
async function claim(admin: Admin, ownerId: string, ctx: GuideContext, source: 'estudante' | 'preparo') {
  await admin.from('ai_jobs').update({ status: 'failed', finished_at: new Date().toISOString(), error: 'Geração interrompida.' })
    .eq('kind', 'study_guide').eq('status', 'running').eq('input->>cacheKey', ctx.key).lt('started_at', new Date(Date.now() - STUCK_MS).toISOString());
  const { data, error } = await admin.from('ai_jobs').insert({
    owner_id: ownerId, kind: 'study_guide', status: 'running', started_at: new Date().toISOString(),
    input: { cacheKey: ctx.key, noticeId: ctx.noticeId, depth: ctx.input.depth, source },
  }).select('id').single();
  if (error?.code === '23505') return null;
  if (error) throw new Error(error.message);
  return data!.id as string;
}

// Questões reais da banca nos assuntos da sessão: primeiro as já guardadas; faltando, busca (6 créditos por questão, uma
// vez, e elas ficam guardadas). Qualquer falha aqui só tira o perfil da banca: a apostila sai do mesmo jeito.
async function boardEvidence(admin: Admin, ownerId: string, ctx: GuideContext): Promise<BoardQuestion[]> {
  const { input } = ctx;
  if (!input.banca) return [];
  const quest = new QuestClient(Deno.env.get('QUEST_API_KEY') ?? '');
  const usage: GeminiUsage = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 }, started = Date.now();
  const deps = mapDeps(admin, quest, usage);
  try {
    const sm = await ensureSubjectMap(admin, quest, deps, ownerId, ctx.subjectId, async () => {
      const { data: all } = await admin.from('notice_topics').select('text, position').eq('subject_id', ctx.subjectId).order('position');
      return { name: input.subject, board: input.banca, topics: (all ?? []).map((t) => t.text), organization: ctx.organization };
    });
    const filter = await ensureSessionMap(admin, deps, ownerId, ctx.sessionId, sm.materia, async () => ({ subject: input.subject, title: input.title, keyword: ctx.keyword, topics: input.topics, organization: ctx.organization }));
    // Cobrança real da banca em cada assunto (3 créditos por assunto, uma vez por sessão): a escolha do aprofundamento usa
    // essa medida antes mesmo de a sessão buscar questões.
    if (!filter.incidence && filter.materia && filter.assuntos.length) {
      try {
        const incidence = await measureIncidence((params) => quest.count(params), filter, sm.banca);
        await admin.from('qbank_session_maps').update({ incidence }).eq('session_id', ctx.sessionId);
      } catch (e) { console.error('incidence:', e); }
    }
    // Atualidades envelhece rápido, e sem banca identificada não há o que observar.
    if (!sm.banca || !filter.materia || !filter.assuntos.length || /atualidade/i.test(filter.materia)) return [];
    const { data: cached } = await admin.from('qbank_questions').select('payload').in('materia', [...new Set(filter.assuntos.map((a) => materiaOf(filter, a)!))]).in('assunto', filter.assuntos).is('dup_of', null).limit(300);
    const found = (cached ?? []).map((c) => c.payload as PublicQuestion).filter((q) => normalizeText(q.prova?.banca ?? '') === normalizeText(sm.banca));
    const perAssunto = Math.ceil(BOARD_SAMPLE_MAX / filter.assuntos.length);
    for (const assunto of filter.assuntos) {
      if (found.length >= BOARD_SAMPLE_MAX) break;
      const missing = perAssunto - found.filter((q) => q.assunto === assunto).length;
      if (missing <= 0) continue;
      const r = await quest.questoes({ banca: sm.banca, materia: materiaOf(filter, assunto)!, assunto }, Math.min(missing, BOARD_SAMPLE_MAX - found.length));
      await cacheQuestions(admin, r.items);
      for (const q of r.items.map(publicQuestion)) if (!found.some((f) => f.qid === q.qid)) found.push(q);
    }
    await logUsage(admin, { ownerId, operation: 'qbank_fetch', model: usage.inputTokens ? (Deno.env.get('GEMINI_MODEL') || 'gemini-3.8-flash') : 'quest-api', promptVersion: QMAP_PROMPT_VERSION, usage: usage.inputTokens ? usage : null, latencyMs: Date.now() - started, status: 'ok', credits: quest.credits });
    return boardSample(found.map((q) => ({ assunto: q.assunto, ano: q.prova?.ano, enunciado: plain(q.enunciado), alternativas: q.alternativas.map((a) => `${a.letra}) ${plain(a.texto)}`) })));
  } catch (err) {
    console.error('boardEvidence:', err);
    return [];
  }
}

// Espera máxima pelos mais cobrados antes de escrever: sem eles a apostila só perde os destaques.
const HOT_WAIT_MS = 12_000;

// Temas que o estudante já concluiu, do mais recente ao mais antigo: a apostila não define de novo os termos deles. Falha
// aqui só tira a lista.
async function studiedTitles(admin: Admin, ownerId: string, sessionId: string): Promise<string[]> {
  const { data, error } = await admin.from('tasks').select('title, session_id').eq('owner_id', ownerId).eq('kind', 'theory').not('done_at', 'is', null)
    .neq('session_id', sessionId).order('done_at', { ascending: false }).limit(MAX_STUDIED * 2);
  if (error) console.error('temas estudados:', error.message);
  return (data ?? []).map((t) => String(t.title ?? ''));
}

// Tempo que resta até o prazo; pouco demais para uma chamada à IA, falha já (e o catch grava o estado certo).
function remaining(deadline: number) {
  const left = deadline - Date.now();
  if (left < 8_000) throw new Error('Tempo esgotado ao escrever a apostila.');
  return left;
}

async function generate(admin: Admin, ownerId: string, jobId: string, ctx: GuideContext, deadline: number) {
  const { key, articles, cargo, duties, otherRoles } = ctx;
  const { model, apiKey } = aiFor('guide'), started = Date.now();
  // Destaques dos mais cobrados e seções sem trecho: só no prompt (a chave do cache não muda).
  const hot = await ensureHot(admin, ownerId, ctx.hot, HOT_WAIT_MS);
  const studied = ctx.input.depth === 'revisao' ? [] : await studiedTitles(admin, ownerId, ctx.sessionId);
  const notes = [studiedNote(studied), hotGuideNote(hot), ctx.omitted.length ? `A sessão tem mais artigos do que os trechos acima; ficaram de fora estas seções: ${ctx.omitted.slice(0, 20).join('; ')}. Na introdução, diga ao candidato para lê-las na lei seca.` : ''].filter(Boolean);
  const input = { ...ctx.input, notes };
  let usage: GeminiUsage | null = null, text: GuideText | null = null, split = false, saved: Guide | null = null;
  const add = (u: GeminiUsage) => { usage = usage ? { inputTokens: usage.inputTokens + u.inputTokens, outputTokens: usage.outputTokens + u.outputTokens, thinkingTokens: usage.thinkingTokens + u.thinkingTokens } : u; };
  const save = async (content: Guide | (Guide & { parcial: true }), board: number) => {
    const v = verifyGuide(applyBoardEvidence(content, input.banca, board), articles, input.subject, ctx.extra, input.juris);
    if (ctx.fromUpload) Object.assign(v.guide, { norma_enviada: true });
    const { error } = await admin.from('study_guides').upsert({
      cache_key: key, depth: input.depth, subject_name: input.subject, subject_key: normalizeText(input.subject), banca: normalizeText(input.banca), topic_keys: topicKeys(input.topics),
      title: input.title, content: v.guide, sources: lawKeys(input.law, [...input.juris, ...input.fontes]), unlisted_sources: unlistedLaws([input.title, ...input.topics].join('\n')), unverified: v.unverified,
      model, prompt_version: guideVersion(input.depth), created_at: new Date().toISOString(),
    }, { onConflict: 'cache_key' });
    if (error) throw new Error(error.message);
    return v.guide;
  };
  // Formato predominante da banca na matéria: as questões de fixação seguem ele.
  const format = async () => String((await admin.from('qbank_subject_maps').select('banca_tipo').eq('subject_id', ctx.subjectId).maybeSingle()).data?.banca_tipo ?? '');
  // Formato da banca também no texto: os casos do tipo "questão", no meio das seções, seguem ele.
  const boardFormat = input.depth === 'revisao' ? Promise.resolve('') : format().catch(() => '');
  const ask = <T,>(schema: z.ZodType<T>, jsonSchema: unknown, stage?: string) => boardFormat.then((fmt) => generateJson({ apiKey, model, schema, jsonSchema, temperature: 0.3, thinkingLevel: GUIDE_THINKING, timeoutMs: remaining(deadline),
    parts: [{ text: guidePrompt({ ...input, cargo, duties, otherRoles, format: fmt, part: 'texto', stage }) }] })).then((r) => { add(r.usage); return r.data; });
  // Texto da apostila em partes: o roteiro aparece na hora e cada parte é gravada quando fica pronta (as gravações vão em
  // fila, para uma não passar a outra). Sem roteiro, ou sem nenhuma seção escrita, volta ao texto numa chamada só.
  const writeText = async (): Promise<GuideText> => {
    const outline = await ask(GuideOutline, guideOutlineJsonSchema(), guideStage({ kind: 'roteiro' })).catch((e) => { console.error('roteiro:', e); return null; });
    if (!outline?.secoes.length) return await ask(GuideText, guideTextJsonSchema());
    split = true;
    const state = textFromOutline(outline), pending = new Set(outline.secoes.map((_, i) => i));
    let queue = Promise.resolve();
    const show = () => { queue = queue.then(async () => { await save(partialGuide(state, [...pending]), 0); }).catch((e) => console.error('parcial:', e)); };
    show();
    const sections = sectionGroups(outline.secoes.length).map((indices) =>
      ask(GuideSections, guideSectionsJsonSchema(), guideStage({ kind: 'secoes', outline, indices })).then((r) => {
        indices.forEach((i, k) => { const x = r.secoes[k]; if (x?.texto.trim()) state.secoes[i] = { ...state.secoes[i]!, texto: x.texto, exemplos: [], casos: x.casos ?? [] }; });
      }).catch((e) => console.error('seções', indices, e)).finally(() => { indices.forEach((i) => pending.delete(i)); show(); }));
    const extras = ask(GuideExtras, guideExtrasJsonSchema(), guideStage({ kind: 'extras', outline })).then((r) => {
      state.quadros = r.quadros; state.legislacao = r.legislacao; show();
    }).catch((e) => console.error('quadros e lei:', e));
    await Promise.all([...sections, extras]);
    await queue;
    // Seção que falhou sai da apostila; sem nenhuma, a apostila é escrita de novo numa chamada só.
    state.secoes = state.secoes.filter((x) => x.texto.trim());
    return state.secoes.length ? state : await ask(GuideText, guideTextJsonSchema());
  };
  try {
    if (input.depth === 'revisao') {
      // A revisão não tem seções, então não tem "como a banca cobra": não compra questões da banca. Sai em duas metades
      // paralelas; a primeira que chega já aparece na tela.
      const base = { ...input, cargo, boardQuestions: [], format: await format(), duties, otherRoles };
      const halves: [Partial<Guide> | null, Partial<Guide> | null] = [null, null];
      let shown = Promise.resolve();
      const half = (i: 0 | 1) => generateJson({ apiKey, model, schema: ReviewHalves[i] as z.ZodType<Partial<Guide>>, jsonSchema: reviewHalfJsonSchema(i), temperature: 0.3, thinkingLevel: GUIDE_THINKING, timeoutMs: remaining(deadline),
        parts: [{ text: guidePrompt({ ...base, stage: reviewStage(i) }) }] }).then((r) => {
        add(r.usage);
        halves[i] = r.data;
        if (!halves[1 - i]) shown = shown.then(async () => { await save({ ...trimReview(mergeReviewHalves(halves[0] ?? {}, halves[1] ?? {})), parcial: true }, 0); }).catch(() => {});
      });
      const results = await Promise.allSettled([half(0), half(1)]);
      await shown;
      if (results.every((r) => r.status === 'rejected')) throw (results[0] as PromiseRejectedResult).reason;
      saved = await save(trimReview(mergeReviewHalves(halves[0] ?? {}, halves[1] ?? {})), 0);
    } else {
      // Prática em paralelo, com raciocínio baixo (o tempo é de escrita): começa quando as questões da banca chegam.
      const practice = boardEvidence(admin, ownerId, ctx).then(async (boardQuestions) => {
        const p = await generateJson({ apiKey, model, schema: GuidePractice, jsonSchema: guidePracticeJsonSchema(), temperature: 0.3, thinkingLevel: GUIDE_THINKING, timeoutMs: remaining(deadline),
          parts: [{ text: guidePrompt({ ...input, cargo, boardQuestions, format: await format(), duties, otherRoles, part: 'pratica' }) }] });
        add(p.usage);
        return { data: p.data, board: boardQuestions.length };
      });
      practice.catch(() => {}); // a falha é tratada no await abaixo
      text = await writeText();
      const p = await practice;
      saved = await save(mergeGuide(text, p.data), p.board);
    }
    await admin.from('ai_jobs').update({ status: 'succeeded', finished_at: new Date().toISOString() }).eq('id', jobId);
    // "+partes": escrita em partes (a chave do cache continua a da versão do prompt, para não refazer as apostilas já feitas).
    await logUsage(admin, { ownerId, jobId, operation: 'study_guide', model, promptVersion: `${guideVersion(input.depth)}${split || input.depth === 'revisao' ? '+partes' : ''}${input.depth === 'revisao' ? '' : CASES_TAG + TONE_TAG}`, usage, latencyMs: Date.now() - started, status: 'ok' });
    // Já com a apostila na tela: a conferência corrige o que estiver errado, e os artigos relacionados chegam em seguida.
    if (saved && deadline - Date.now() > CHECK_MIN_MS) await checkGuide(admin, ownerId, ctx, key, saved, deadline).catch((e) => console.error('conferência:', e));
    if (wantsRelated(input.depth) && deadline - Date.now() > RELATED_MIN_MS) await ensureRelated(admin, ownerId, ctx, key).catch((e) => console.error('related:', e));
  } catch (err) {
    if (err instanceof GeminiError && err.usage) add(err.usage);
    // Prática falhou com o texto já gravado: a apostila fica só com o texto, sem esperar mais.
    if (text) {
      const { parcial: _, ...done } = partialGuide(text);
      await save(done, 0).catch(() => {});
    } else {
      // Texto incompleto (roteiro e só algumas seções) não fica no cache: seria servido como apostila pronta.
      await admin.from('study_guides').delete().eq('cache_key', key).eq('content->>parcial', 'true');
    }
    const message = err instanceof Error ? err.message : String(err);
    await admin.from('ai_jobs').update({ status: 'failed', finished_at: new Date().toISOString(), error: message.slice(0, 1000) }).eq('id', jobId);
    await logUsage(admin, { ownerId, jobId, operation: 'study_guide', model, promptVersion: guideVersion(input.depth), usage, latencyMs: Date.now() - started, status: 'error', error: message }).catch(() => {});
  }
}

// Conferência pela IA, com o texto oficial da lei que a apostila usou: troca trechos errados, tira casos e questões com
// resposta errada ou ambígua. Grava o resultado em content.conferencia (versão, data, quanto mudou).
async function checkGuide(admin: Admin, ownerId: string, ctx: GuideContext, cacheKey: string, guide: Guide, deadline: number) {
  const { model, apiKey } = aiFor('guide'), started = Date.now();
  let usage: GeminiUsage | null = null;
  try {
    const items = checkItems(guide);
    if (!items.length) return;
    const r = await generateJson({ apiKey, model, schema: GuideCheck, jsonSchema: guideCheckJsonSchema(), temperature: 0, thinkingLevel: 'medium', timeoutMs: Math.min(CHECK_MAX_MS, deadline - Date.now() - 3_000),
      parts: [{ text: checkPrompt({ subject: ctx.input.subject, title: ctx.input.title ?? '', law: ctx.input.law }, items) }] });
    usage = r.usage;
    const { guide: fixed, fixed: nFixed, removed, kept } = applyCheck(guide, r.data.problemas);
    const conferencia = { versao: CHECK_PROMPT_VERSION, em: new Date().toISOString(), corrigidos: nFixed, removidos: removed, nao_corrigidos: kept };
    const { error } = await admin.from('study_guides').update({ content: { ...fixed, conferencia } }).eq('cache_key', cacheKey);
    if (error) throw new Error(error.message);
    if (kept.length) console.warn('conferência sem correção aplicável:', kept);
    await logUsage(admin, { ownerId, operation: 'guide_check', model, promptVersion: CHECK_PROMPT_VERSION, usage, latencyMs: Date.now() - started, status: 'ok' });
  } catch (err) {
    if (err instanceof GeminiError && err.usage) usage = err.usage;
    const message = err instanceof Error ? err.message : String(err);
    await logUsage(admin, { ownerId, operation: 'guide_check', model, promptVersion: CHECK_PROMPT_VERSION, usage, latencyMs: Date.now() - started, status: 'error', error: message }).catch(() => {});
  }
}

// Artigos relacionados (completa e aprofundamento): os citados fora dos trechos da sessão ganham o texto oficial e, da IA,
// como complementam o tema, ou o sinal de que a frase da apostila não confere com eles. Uma vez por apostila (gravado nela);
// a trava é a própria coluna. Artigo fora da base de leis fica só com o aviso de conferir.
const RELATED_RETRY_MS = 3600 * 1000;
type RelatedState = RelatedArticle[] | { running?: string; failed?: string } | null | undefined;
const wantsRelated = (depth: GuideDepth) => depth !== 'revisao';
const relatedPending = (r: RelatedState) => !Array.isArray(r) && !(r?.failed && Date.now() - new Date(r.failed).getTime() < RELATED_RETRY_MS);

async function ensureRelated(admin: Admin, ownerId: string, ctx: GuideContext, cacheKey: string) {
  const now = Date.now(), stale = new Date(now - STUCK_MS).toISOString(), retry = new Date(now - RELATED_RETRY_MS).toISOString();
  const { data: claimed } = await admin.from('study_guides').update({ related: { running: new Date(now).toISOString() } }).eq('cache_key', cacheKey)
    .or(`related.is.null,related->>running.lt.${stale},related->>failed.lt.${retry}`).select('content').maybeSingle();
  if (!claimed) return;
  const model = Deno.env.get('GEMINI_MODEL') || 'gemini-3.8-flash', apiKey = Deno.env.get('GEMINI_API_KEY') ?? '';
  let usage: GeminiUsage | null = null;
  try {
    const refs = outsideRefs(guideCitationText(claimed.content as Guide), ctx.articles, ctx.input.subject, ctx.extra);
    const items: { ref: string; context: string; text: string }[] = [];
    const norms = new Map<string, string | null>();
    for (const r of refs) {
      const law = lawByKey(r.lawKey, ctx.extra);
      if (!law) continue;
      if (!norms.has(law.urn)) norms.set(law.urn, ((await admin.from('legal_norms').select('id').eq('urn', law.urn).limit(1).maybeSingle()).data?.id as string | undefined) ?? null);
      const normId = norms.get(law.urn);
      if (!normId) continue;
      const { data: arts } = await admin.from('legal_articles').select('suffix, text').eq('norm_id', normId).eq('num', r.num).limit(5);
      const art = (arts ?? []).find((a) => String(a.suffix ?? '') === r.suffix);
      if (art?.text) items.push({ ref: r.ref, context: r.context, text: String(art.text) });
    }
    let related: RelatedArticle[] = [];
    if (items.length) {
      const res = await generateJson({ apiKey, model, schema: RelatedVerdicts, jsonSchema: relatedJsonSchema(), thinkingLevel: 'low', timeoutMs: 40_000,
        parts: [{ text: relatedPrompt({ subject: ctx.input.subject, title: ctx.input.title }, items) }] });
      usage = res.usage;
      related = mergeRelated(items, res.data);
    }
    const { error } = await admin.from('study_guides').update({ related }).eq('cache_key', cacheKey);
    if (error) throw new Error(error.message);
    if (usage) await logUsage(admin, { ownerId, operation: 'guide_related', model, promptVersion: RELATED_PROMPT_VERSION, usage, latencyMs: Date.now() - now, status: 'ok' });
  } catch (err) {
    if (err instanceof GeminiError && err.usage) usage = err.usage;
    const message = err instanceof Error ? err.message : String(err);
    await admin.from('study_guides').update({ related: { failed: new Date().toISOString() } }).eq('cache_key', cacheKey);
    await logUsage(admin, { ownerId, operation: 'guide_related', model, promptVersion: RELATED_PROMPT_VERSION, usage, latencyMs: Date.now() - now, status: 'error', error: message }).catch(() => {});
  }
}

// Pente-fino da reta final: "para memorizar" e pegadinhas das apostilas que já existem para as sessões concluídas da
// matéria da tarefa, da estudada há mais tempo para a mais recente. Só lê: nunca gera apostila nem gasta IA.
const PENTE_MAX = 30;
async function penteFino(auth: Auth, admin: Admin, taskId: string) {
  const { data: task } = await auth.client.from('tasks').select('plan_id, subject_id').eq('id', taskId).maybeSingle();
  if (!task?.subject_id) return [];
  const { data: done } = await auth.client.from('tasks').select('subject_id, session_id').eq('plan_id', task.plan_id).eq('subject_id', task.subject_id)
    .eq('kind', 'theory').not('session_id', 'is', null).not('done_at', 'is', null).order('done_at').limit(500);
  const sessions = [...new Map((done ?? []).map((t) => [t.session_id as string, t])).values()].slice(0, PENTE_MAX);
  const items = await Promise.all(sessions.map(async (t) => {
    const ctx = await resolve(auth.client, admin, auth.user.id, t, 'completa');
    if (!ctx) return null;
    const revisao = { ...ctx, input: { ...ctx.input, depth: 'revisao' as const }, key: guideCacheKey({ ...ctx.input, depth: 'revisao', cargo: ctx.cargo }) };
    // Da completa, o que memorizar e as pegadinhas; da revisão (se já existe), os mnemônicos e os gatilhos.
    const [full, review] = await Promise.all([findGuide(admin, ctx), findGuide(admin, revisao)]);
    type Bits = { memorizar?: string[]; pegadinhas?: string[]; mnemonicos?: { alvo: string; mnemonico: string; explicacao: string }[]; gatilhos?: { pista: string; resposta: string }[] };
    const c = (full ?? review)?.content as Bits | undefined, r = review?.content as Bits | undefined;
    return {
      sessionId: ctx.sessionId, title: ctx.input.title, memorizar: c?.memorizar ?? [], pegadinhas: c?.pegadinhas ?? [],
      mnemonicos: r?.mnemonicos ?? [], gatilhos: r?.gatilhos ?? [], hasGuide: !!(full ?? review),
    };
  }));
  return items.filter((i) => i !== null);
}

// Uma de cada vez e na ordem do cronograma. O que já existe não conta no limite.
// Data no fuso do estudante (as tarefas são datadas nele): em UTC, depois das 21 h "hoje" já seria amanhã.
const localDate = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(ms));

// Estudando: concluiu tarefa ou respondeu questão há pouco, ou o cronograma acabou de ser criado.
async function studying(auth: Auth, planId: string) {
  const since = new Date(Date.now() - PREPARE_ACTIVE_DAYS * 864e5).toISOString();
  const [{ count: done }, { count: answered }, { data: plan }] = await Promise.all([
    auth.client.from('tasks').select('id', { count: 'exact', head: true }).eq('plan_id', planId).gte('done_at', since),
    auth.client.from('question_attempts').select('id', { count: 'exact', head: true }).eq('owner_id', auth.user.id).gte('created_at', since),
    auth.client.from('study_plans').select('created_at').eq('id', planId).maybeSingle(),
  ]);
  return !!done || !!answered || (!!plan && plan.created_at >= since);
}

async function prepare(auth: Auth, admin: Admin, planId: string, deadline: number) {
  if (!await studying(auth, planId)) return;
  const from = localDate(Date.now()), to = localDate(Date.now() + PREPARE_DAYS * 864e5);
  const { data: tasks } = await auth.client.from('tasks').select('subject_id, session_id').eq('plan_id', planId).is('superseded_in_version', null).is('done_at', null)
    .not('session_id', 'is', null).gte('date', from).lte('date', to).order('date').order('position').limit(20);
  const seen = new Set<string | null>();
  let made = 0;
  for (const task of tasks ?? []) {
    if (made >= PREPARE_MAX) break;
    if (seen.has(task.session_id)) continue;
    seen.add(task.session_id);
    const ctx = await resolve(auth.client, admin, auth.user.id, task, 'completa');
    if (!ctx || await findGuide(admin, ctx)) continue;
    const job = await lastJob(admin, ctx.key);
    const { data: failed } = await admin.from('ai_jobs').select('id').eq('kind', 'study_guide').eq('status', 'failed').eq('input->>cacheKey', ctx.key)
      .gte('created_at', new Date(Date.now() - PREPARE_RETRY_MS).toISOString()).limit(1);
    if (isRunning(job) || failed?.length) continue;
    const jobId = await claim(admin, auth.user.id, ctx, 'preparo');
    if (!jobId) continue;
    await generate(admin, auth.user.id, jobId, ctx, deadline);
    made++;
  }
}

// Acervo da tela Revisões: dos temas já estudados (com revisão de teoria), o mapa mental, os mnemônicos (os da apostila e os
// gerados a mais) e os gatilhos de prova. Vem da revisão curta; sem ela, da apostila completa. Nada é gerado aqui.
const LIBRARY_MAX = 200, LIBRARY_PREPARE_MAX = 3, LIBRARY_PREPARE_MIN_MS = 30 * 1000;
async function library(auth: Auth, admin: Admin, planId: string) {
  const { data: rows } = await auth.client.from('theory_reviews').select('task_id, session_id, task:tasks(title, subject_id)').eq('plan_id', planId).limit(LIBRARY_MAX);
  type Row = { task_id: string; session_id: string | null; task: { title: string; subject_id: string | null } | null };
  const one = async (r: Row) => {
    const task = { subject_id: r.task?.subject_id ?? null, session_id: r.session_id };
    const ctx = await resolve(auth.client, admin, auth.user.id, task, 'revisao').catch(() => null);
    if (!ctx) return null;
    let guide = await findGuide(admin, ctx);
    const hasReview = !!guide && !guide.content?.parcial;
    if (!hasReview) {
      const full = await resolve(auth.client, admin, auth.user.id, task, 'completa').catch(() => null);
      const g = full && await findGuide(admin, full);
      guide = g && !g.content?.parcial ? g : null;
    }
    const c = (guide?.content ?? {}) as MnemoSheet;
    return {
      taskId: r.task_id, title: r.task?.title ?? '', subjectId: r.task?.subject_id ?? null, guideId: guide?.id ?? null, hasReview,
      esquema: c.esquema ?? [], mnemonicos: c.mnemonicos ?? [], gatilhos: c.gatilhos ?? [], ficha: (guide?.content as { ficha?: unknown } | undefined)?.ficha ?? null,
    };
  };
  const list = (rows ?? []) as unknown as Row[], themes: NonNullable<Awaited<ReturnType<typeof one>>>[] = [];
  for (let i = 0; i < list.length; i += 10) for (const t of await Promise.all(list.slice(i, i + 10).map(one))) if (t) themes.push(t);
  const ids = themes.map((t) => t.guideId).filter((x): x is string => !!x);
  const { data: extra } = ids.length ? await admin.from('guide_mnemonics').select('guide_id, items').eq('prompt_version', MNEMO_MORE_VERSION).in('guide_id', ids) : { data: [] };
  const extraOf = new Map((extra ?? []).map((e) => [e.guide_id as string, e.items as MnemonicItem[]]));
  return themes.map((t) => ({ ...t, extra: t.guideId ? extraOf.get(t.guideId) ?? null : null }));
}

// Revisões curtas que faltam no Acervo, uma depois da outra enquanto houver tempo (cada uma leva cerca de 10 s).
async function libraryPrepare(auth: Auth, admin: Admin, taskIds: string[], deadline: number) {
  const { data: tasks } = await auth.client.from('tasks').select('subject_id, session_id').in('id', taskIds.slice(0, LIBRARY_PREPARE_MAX));
  for (const task of tasks ?? []) {
    if (deadline - Date.now() < LIBRARY_PREPARE_MIN_MS) break;
    const ctx = await resolve(auth.client, admin, auth.user.id, task, 'revisao');
    if (!ctx || await findGuide(admin, ctx)) continue;
    const { data: failed } = await admin.from('ai_jobs').select('id').eq('kind', 'study_guide').eq('status', 'failed').eq('input->>cacheKey', ctx.key)
      .gte('created_at', new Date(Date.now() - PREPARE_RETRY_MS).toISOString()).limit(1);
    if (isRunning(await lastJob(admin, ctx.key)) || failed?.length) continue;
    const jobId = await claim(admin, auth.user.id, ctx, 'preparo');
    if (jobId) await generate(admin, auth.user.id, jobId, ctx, deadline);
  }
}

// Mnemônicos novos de um tema, só com os fatos da apostila e sem repetir os dela. Uma vez por apostila (cache
// compartilhado); lista vazia quando a IA não achou o que mnemonizar.
async function moreMnemonics(admin: Admin, ownerId: string, guideId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(guideId)) return [];
  const { data: hit } = await admin.from('guide_mnemonics').select('items').eq('guide_id', guideId).eq('prompt_version', MNEMO_MORE_VERSION).maybeSingle();
  if (hit) return hit.items as MnemonicItem[];
  const { data: guide } = await admin.from('study_guides').select('id, subject_name, title, banca, content').eq('id', guideId).maybeSingle();
  if (!guide || guide.content?.parcial) return [];
  const sheet = guide.content as MnemoSheet;
  const model = Deno.env.get('GEMINI_MODEL') || 'gemini-3.8-flash', apiKey = Deno.env.get('GEMINI_API_KEY') ?? '', started = Date.now();
  let usage: GeminiUsage | null = null;
  try {
    const r = await generateJson({ apiKey, model, schema: MoreMnemonics, jsonSchema: moreMnemonicsJsonSchema(), temperature: 0.6, thinkingLevel: 'low', timeoutMs: 40_000,
      parts: [{ text: moreMnemonicsPrompt({ subject: guide.subject_name, title: guide.title, banca: String(guide.banca ?? '') }, sheet) }] });
    usage = r.usage;
    const items = cleanMnemonics(r.data.mnemonicos, sheet.mnemonicos ?? []);
    await admin.from('guide_mnemonics').upsert({ guide_id: guideId, prompt_version: MNEMO_MORE_VERSION, items, model }, { onConflict: 'guide_id,prompt_version', ignoreDuplicates: true });
    await logUsage(admin, { ownerId, operation: 'more_mnemonics', model, promptVersion: MNEMO_MORE_VERSION, usage, latencyMs: Date.now() - started, status: 'ok' });
    return items;
  } catch (err) {
    if (err instanceof GeminiError && err.usage) usage = err.usage;
    const message = err instanceof Error ? err.message : String(err);
    await logUsage(admin, { ownerId, operation: 'more_mnemonics', model, promptVersion: MNEMO_MORE_VERSION, usage, latencyMs: Date.now() - started, status: 'error', error: message }).catch(() => {});
    throw new Error('Não foi possível criar mnemônicos agora.');
  }
}

// Certo ou errado da revisão da semana, a partir da revisão curta pronta. Uma vez por revisão (cache compartilhado);
// lista vazia quando a revisão não existe, ainda está sendo escrita ou a IA não montou um exercício bom.
async function trueFalse(admin: Admin, ownerId: string, guideId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(guideId)) return [];
  const { data: hit } = await admin.from('review_true_false').select('items').eq('guide_id', guideId).eq('prompt_version', TF_PROMPT_VERSION).maybeSingle();
  if (hit) return hit.items as TrueFalseItem[];
  const { data: guide } = await admin.from('study_guides').select('id, depth, subject_name, title, banca, content').eq('id', guideId).maybeSingle();
  if (!guide || guide.depth !== 'revisao' || guide.content?.parcial) return [];
  const model = Deno.env.get('GEMINI_MODEL') || 'gemini-3.8-flash', apiKey = Deno.env.get('GEMINI_API_KEY') ?? '', started = Date.now();
  let usage: GeminiUsage | null = null;
  try {
    const r = await generateJson({ apiKey, model, schema: TrueFalse, jsonSchema: trueFalseJsonSchema(), temperature: 0.4, thinkingLevel: 'low', timeoutMs: 40_000,
      parts: [{ text: trueFalsePrompt({ subject: guide.subject_name, title: guide.title, banca: String(guide.banca ?? '') }, trimReview(guide.content) as TfSheet) }] });
    usage = r.usage;
    const items = cleanTrueFalse(r.data.itens);
    await admin.from('review_true_false').upsert({ guide_id: guideId, prompt_version: TF_PROMPT_VERSION, items, model }, { onConflict: 'guide_id,prompt_version', ignoreDuplicates: true });
    await logUsage(admin, { ownerId, operation: 'review_tf', model, promptVersion: TF_PROMPT_VERSION, usage, latencyMs: Date.now() - started, status: 'ok' });
    return items;
  } catch (err) {
    if (err instanceof GeminiError && err.usage) usage = err.usage;
    const message = err instanceof Error ? err.message : String(err);
    await logUsage(admin, { ownerId, operation: 'review_tf', model, promptVersion: TF_PROMPT_VERSION, usage, latencyMs: Date.now() - started, status: 'error', error: message }).catch(() => {});
    return [];
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Método não permitido.' });
  const deadline = Date.now() + BUDGET_MS;
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  const body = await req.json().catch(() => ({}));
  const admin = adminClient();
  try {
    if (body.action === 'prepare') {
      EdgeRuntime.waitUntil(prepare(auth, admin, String(body.planId ?? ''), deadline).catch((e) => console.error('prepare:', e)));
      return json(202, { ok: true });
    }
    if (body.action === 'pente') return json(200, { items: await penteFino(auth, admin, String(body.taskId ?? '')) });
    if (body.action === 'tf') return json(200, { items: await trueFalse(admin, auth.user.id, String(body.guideId ?? '')) });
    if (body.action === 'library') return json(200, { themes: await library(auth, admin, String(body.planId ?? '')) });
    if (body.action === 'library_prepare') {
      const ids = (Array.isArray(body.taskIds) ? body.taskIds : []).map(String).filter((x: string) => /^[0-9a-f-]{36}$/i.test(x));
      EdgeRuntime.waitUntil(libraryPrepare(auth, admin, ids, deadline).catch((e) => console.error('library_prepare:', e)));
      return json(202, { ok: true });
    }
    if (body.action === 'more_mnemonics') return json(200, { items: await moreMnemonics(admin, auth.user.id, String(body.guideId ?? '')) });
    const depth: GuideDepth = body.depth === 'revisao' ? 'revisao' : body.depth === 'aprofundamento' ? 'aprofundamento' : 'completa';
    const { data: task } = await auth.client.from('tasks').select('subject_id, session_id').eq('id', String(body.taskId ?? '')).maybeSingle();
    const ctx = task && await resolve(auth.client, admin, auth.user.id, task, depth);
    if (!ctx) return json(400, { error: 'A apostila é gerada para tarefas de teoria (com sessão de conteúdo).' });
    let guide = await findGuide(admin, ctx);
    // Revisões gravadas antes dos tetos também saem curtas.
    // Apostila só com o texto: a prática ainda está sendo escrita (`parcial`); geração parada não deixa a tela esperando.
    // Parada antes de escrever o texto (seção vazia ou ainda pendente; a função é encerrada aos 150 s sem passar pelo
    // catch): a casca sai e a apostila é gerada de novo. Antes ela era servida como pronta e a tela ficava em "Escrevendo
    // esta seção…" para sempre.
    let broken = false;
    if (guide?.content?.parcial && !isRunning(await lastJob(admin, ctx.key))) {
      const c = guide.content as { pendentes?: number[]; secoes?: { texto?: string }[] };
      if (c.pendentes?.length || !c.secoes?.length || c.secoes.some((s) => !s.texto?.trim())) {
        await admin.from('study_guides').delete().eq('id', guide.id).eq('content->>parcial', 'true');
        guide = null; broken = true;
      } else guide.content = { ...guide.content, parcial: undefined };
    }
    if (guide) {
      // Apostila pronta sem os artigos relacionados (as antigas também): faz agora, e a tela espera por eles.
      const pending = wantsRelated(depth) && !guide.content?.parcial && relatedPending(guide.related);
      if (pending) EdgeRuntime.waitUntil(ensureRelated(admin, auth.user.id, ctx, guide.cache_key).catch((e) => console.error('related:', e)));
      return json(200, { guide: depth === 'revisao' ? { ...guide, content: trimReview(guide.content) } : guide, relatedPending: pending });
    }
    if (body.poll && !broken) {
      const job = await lastJob(admin, ctx.key);
      if (!isRunning(job) && job?.status !== 'succeeded') return json(502, { error: 'Não foi possível gerar a apostila agora.' });
      return json(202, { pending: true });
    }
    const jobId = await claim(admin, auth.user.id, ctx, 'estudante');
    if (jobId) EdgeRuntime.waitUntil(generate(admin, auth.user.id, jobId, ctx, deadline));
    return json(202, { pending: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return json(502, { error: 'Não foi possível gerar a apostila agora.', detail: message.slice(0, 300) });
  }
});
