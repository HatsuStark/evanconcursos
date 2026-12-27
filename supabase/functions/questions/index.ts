// Edge Function "questions": questões do banco (Quest API) dentro do app.
//   {action:'next', taskId, count, exclude?} → questões da sessão (sem gabarito), sem repetir as já respondidas; na revisão
//                                            semanal, os erros vencidos do caderno do concurso (exclude: os já mostrados)
//   {action:'answer', qid, chosen, taskId? | context:'free'|'review', timeMs?} → corrige no servidor e registra
//   {action:'explain', qid, taskId?}      → explicação da IA ancorada nos artigos oficiais (cache por questão)
//   {action:'mnemonic', qid, taskId?}     → mnemônico compartilhado (ou nenhum), vira flashcard do estudante
//   {action:'hint', qid, level, taskId?}  → dicas em graus até `level` (cache por questão); registra o grau usado
// A chave da Quest API e o gabarito ficam só no servidor. taskId é opcional fora do cronograma.
import { generateJson, type GeminiUsage } from '../../../shared/ai/gemini.ts';
import { bancaStyle, needsTrecho, quotesInText, styleKind, type BancaStyle } from '../../../shared/qbank/banca-style.ts';
import { themeFamily, themeKind, arrangeBatch, generatedRoom, GENERATED_EXAMPLES, GENERATED_MAX, GENERATED_PROMPT_VERSION, GeneratedQuestions, generatedJsonSchema, generatedPrompt, generatedTheme, guideDigest, toPublic, citesUnknownPrecedent, answerText, coveredLine, dropRepeated, GENERATED_JURIS_MAX, type GenJuris } from '../../../shared/qbank/generated.ts';
import { guideCacheKey, roleSpecific } from '../../../shared/ai/guide.ts';
import { missingMark } from '../../../shared/ai/marks.ts';
import { loadLawSources } from '../_shared/law.ts';
import { topicJuris } from '../_shared/juris.ts';
import { DEEP_PREFIX, PRACTICE_PREFIX } from '../../../shared/ai/plan.ts';
import { ownLaws } from '../_shared/legal.ts';
import { prunedAssuntos, rejectedIds, RELEVANCE_PROMPT_VERSION, RelevanceVerdicts, relevanceJsonSchema, relevancePrompt } from '../../../shared/qbank/relevance.ts';
import { normalizeText } from '../../../shared/ai/notice.ts';
import { isNextPart, partOf } from '../../../shared/domain/parts.ts';
import { pickPracticeTheme } from '../../../shared/domain/weekly-practice.ts';
import { findLawRefs, inRanges, rangesOrFilter, storedLawRefs, type LawRef } from '../../../shared/legal/refs.ts';
import { lawByKey } from '../../../shared/legal/registry.ts';
import { lawExcerpts as articleExcerpts } from '../../../shared/legal/excerpt.ts';
import { QuestClient, type QuestQuestion } from '../../../shared/qbank/client.ts';
import { OWN_PREFIX } from '../../../shared/qbank/own.ts';
import {
  equalIncidence, EXPLAIN_PROMPT_VERSION, Explanation, explainPrompt, explanationJsonSchema, inTurn, measureIncidence, planPicks,
  DEEP_DIFFICULTIES, materiaOf, orgaoKeyword, QMAP_PROMPT_VERSION, recentMinYear, roleKeyword, searchFilters, SESSION_ASSUNTOS, SESSION_DIFFICULTIES, type Incidence, type SessionFilter,
} from '../../../shared/qbank/map.ts';
import { hedged } from '../../../shared/ai/hedge.ts';
import { HINT_PROMPT_VERSION, Hints, hintSteps, hintsJsonSchema, hintsPrompt } from '../../../shared/qbank/hints.ts';
import { conceptKey, MNEMONIC_PROMPT_VERSION, MnemonicChoice, mnemonicJsonSchema, mnemonicPrompt, pickExisting } from '../../../shared/qbank/mnemonic.ts';
import { adminClient, CORS, json, logUsage, requireUser } from '../_shared/http.ts';
import { activePlan, cursorExhausted, ensureBoardFormat, loadCursors, ensureCarreiras, ensureNarrowing, fromCache, ensureSessionMap, ensureSubjectMap, mapDeps, plain, publicQuestion, questFailure, recordAnswer, takeNewest, upsertFlashcard, withStatus, type PublicQuestion } from '../_shared/qbank.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

// Com alguma questão pronta, não faz o estudante esperar por mais; sem nenhuma, desiste antes do limite da função.
const SOFT_LIMIT_MS = 15_000, HARD_LIMIT_MS = 90_000;
// Rodadas de busca por pedido: a 2ª e a 3ª repõem as questões que a triagem de relevância descartou.
const RELEVANCE_ROUNDS = 3;
// Questões inéditas da IA levam até ~55 s (casos concretos, com questões reais de modelo): só começam se ainda houver tempo
// antes do limite da função (150 s): 60 s de busca + 75 s de geração.
const GENERATE_BEFORE_MS = 60_000, GENERATE_TIMEOUT_MS = 75_000;
// Aluno esperando a IA (nada para mostrar): pede só as que faltam (sem o mínimo de 3, ~metade do tempo), com pedido em dobro
// passado GENERATE_HEDGE_MS, e o lote cheio sai em paralelo para os próximos pedidos. Medição de 14 dias até 08/12/2026: só
// 1 geração em segundo plano; 105 buscas acima de 30 s, todas com o aluno esperando (~2 mil tokens de raciocínio cada).
// REFILL_MIN: banco esgotado no tema e menos que isso de inéditas da IA guardadas: gera o próximo lote depois da resposta.
const GENERATE_HEDGE_MS = 30_000, REFILL_MIN = 3;
// Pedido sem questão que espera a geração de outro pedido do mesmo tema: confere a cada 3 s. Trava mais velha que o limite
// da função é de pedido que morreu sem soltar.
const GENERATE_POLL_MS = 3_000, LOCK_STALE_MS = 150_000;
// Do cache (sem créditos) vem mais do que falta: a triagem descarta parte, e repor custa outra rodada inteira (~5 s).
const cacheWant = (n: number) => Math.max(n * 2, n + 2);
// Banco próprio não gasta crédito: na sessão do cronograma, todas as inéditas dele nos assuntos da sessão vêm de uma vez
// (até OWN_POOL), e o app não volta ao servidor a cada questão. A triagem de relevância vai em blocos paralelos.
const OWN_POOL = 40, SCREEN_CHUNK = 10;
// Pedido em dobro na explicação e na dica (o estudante espera na tela): 30 dias até 01/12/2026, explicação p50 14 s e p90 22 s
// (máx. 90 s), dica p50 8 s e p90 16 s. A segunda cópia sai perto do p90: no máximo ~1 em 10 chamadas custa em dobro.
const EXPLAIN_HEDGE_MS = 20_000, HINT_HEDGE_MS = 12_000;
// Aquecimento: questões da sessão anterior no começo de uma sessão nova.
const WARMUP_QUESTIONS = 3;
// Parte seguinte de um tema: até 5 da parte anterior, nunca mais da metade das questões do dia.
const PART_WARMUP_QUESTIONS = 5;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Método não permitido.' });
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  const body = await req.json().catch(() => ({}));
  const admin = adminClient();
  const quest = new QuestClient(Deno.env.get('QUEST_API_KEY') ?? '');
  const model = Deno.env.get('GEMINI_MODEL') || 'gemini-3.8-flash', apiKey = Deno.env.get('GEMINI_API_KEY') ?? '';
  const usage: GeminiUsage = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 };
  const started = Date.now();
  // Tempo de cada etapa do pedido (devolvido só com `debug`, para medir onde a busca demora).
  const marks: [string, number][] = [];
  const mark = (step: string) => { marks.push([step, Date.now() - started]); };
  const deps = mapDeps(admin, quest, usage);
  const log = (operation: string, status: 'ok' | 'error', error?: string) => logUsage(admin, {
    ownerId: auth.user.id, operation, model: usage.inputTokens ? model : 'quest-api', promptVersion: operation === 'qbank_explain' ? EXPLAIN_PROMPT_VERSION : operation === 'qbank_hint' ? HINT_PROMPT_VERSION : operation === 'qbank_mnemonic' ? MNEMONIC_PROMPT_VERSION : QMAP_PROMPT_VERSION,
    usage: usage.inputTokens ? usage : null, latencyMs: Date.now() - started, status, error, credits: quest.credits,
  });

  try {
    // Tarefa e matéria lidas como o usuário: a RLS garante que são dele. Fora do cronograma não há tarefa.
    const { data: task } = body.taskId
      ? await auth.client.from('tasks').select('id, plan_id, subject_id, session_id, kind').eq('id', String(body.taskId)).maybeSingle()
      : { data: null };
    if (body.taskId && !task) return json(404, { error: 'Tarefa não encontrada.' });
    // Questões da semana (etapa da revisão semanal, `mode: 'mixed'`): cada pedido sorteia um tema já estudado (os da semana
    // primeiro, o mais fraco pesa mais; pickPracticeTheme) e segue a busca normal da sessão dele. A questão volta marcada com
    // o tema (fromSession): a resposta conta para ele. `avoid`: o tema da questão anterior e os que não renderam questão.
    // Reforço sem sessão própria ("questões dos pontos fracos", revisão final da matéria): o mesmo sorteio, só entre os temas
    // já estudados da matéria da tarefa. Assim valem o mapa de assuntos, a triagem e as inéditas da IA do tema; antes a busca
    // ficava em 3 assuntos e, esgotados, a tarefa ficava sem questão. Sem tema concluído na matéria, segue a busca antiga.
    // Lista vazia fica registrada (status ok, `error` = "vazio:motivo tipo tarefa"): scripts/health.mjs acha quem ficou sem questão.
    const missNote = (reason: string) => `vazio:${reason} ${task?.kind ?? 'livre'} ${task?.id ?? ''}`.trim();
    const reinforce = body.action === 'next' && !!task && !task.session_id && !!task.subject_id && (task.kind === 'consolidation' || task.kind === 'final_review');
    const mixed = body.action === 'next' && ((task?.kind === 'weekly_review' && body.mode === 'mixed') || reinforce);
    let practiceFrom: string | null = null;
    // O aprofundamento conta para o tema de origem.
    const themes = new Map<string, { subjectId: string; doneAt: string; attempts: number; correct: number }>(), baseOf = new Map<string, string>();
    if (mixed && task) {
      // Reforço: lê também os temas ainda não concluídos da matéria (a tarefa ativa do plano), para o caso de não haver
      // nenhum concluído: aí valem os agendados até hoje e, sem eles, todos os da matéria. Sem isso, a revisão final de uma
      // matéria ainda não estudada caía na busca por assuntos fracos, sem a IA, e podia ficar sem questão.
      const base0 = () => auth.client.from('tasks').select('done_at, date, session:study_sessions(id, source_session_id, subject_id)')
        .eq('plan_id', task.plan_id).eq('kind', 'theory').not('session_id', 'is', null);
      const { data: doneRows } = reinforce
        ? await base0().eq('subject_id', task.subject_id).is('superseded_in_version', null).limit(3000)
        : await base0().not('done_at', 'is', null).limit(3000);
      type Row = { done_at: string | null; date: string; session: { id: string; source_session_id: string | null; subject_id: string } | null };
      const all = ((doneRows ?? []) as unknown as Row[]).filter((r) => r.session && (!reinforce || r.session.subject_id === task.subject_id));
      const today = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10); // dia em Brasília
      const done = all.filter((r) => r.done_at), due = all.filter((r) => String(r.date).slice(0, 10) <= today);
      for (const r of done.length ? done : due.length ? due : all) {
        const base = r.session!.source_session_id ?? r.session!.id;
        baseOf.set(r.session!.id, base);
        const at = r.done_at ?? `${String(r.date).slice(0, 10)}T12:00:00Z`;
        const t = themes.get(base);
        if (!t) themes.set(base, { subjectId: r.session!.subject_id, doneAt: at, attempts: 0, correct: 0 });
        else if (at > t.doneAt) t.doneAt = at;
      }
      if (!themes.size && !reinforce) { await log('qbank_fetch', 'ok', missNote('sem-temas')); return json(200, { questions: [], reason: 'sem-temas' }); }
    }
    if (mixed && task && themes.size) {
      const { data: tries } = await admin.from('question_attempts').select('session_id, correct').eq('owner_id', auth.user.id).eq('plan_id', task.plan_id)
        .not('session_id', 'is', null).order('created_at', { ascending: false }).limit(10000);
      for (const a of tries ?? []) {
        const t = themes.get(baseOf.get(a.session_id as string) ?? (a.session_id as string));
        if (t) { t.attempts++; if (a.correct) t.correct++; }
      }
      const avoid = Array.isArray(body.avoid) ? (body.avoid as unknown[]).map(String).slice(0, 50) : [];
      // Reforço e fase de questões: o tema que a banca mais cobra sai mais vezes.
      const incidence = new Map<string, number>();
      if (reinforce) {
        const { data: inc } = await auth.client.from('study_sessions').select('id, incidence').in('id', [...themes.keys()].slice(0, 500));
        for (const r of inc ?? []) incidence.set(r.id as string, Number(r.incidence) || 2);
      }
      practiceFrom = pickPracticeTheme([...themes].map(([id, t]) => ({ id, ...t, incidence: incidence.get(id) })), Date.now(), avoid)!;
      // A busca segue como se a tarefa fosse a do tema sorteado (a matéria é lida logo abaixo).
      Object.assign(task, { session_id: practiceFrom, subject_id: themes.get(practiceFrom)!.subjectId });
      mark('tema-da-semana');
    }

    const { data: subject } = task?.subject_id
      ? await auth.client.from('notice_subjects').select('id, name, notice_id, is_core, notice_topics(text, position)').eq('id', task.subject_id).maybeSingle()
      : { data: null };

    if (body.action === 'answer') {
      const context = task ? (task.kind === 'weekly_review' ? 'review' : 'plan') : body.context === 'review' ? 'review' : 'free';
      const r = await recordAnswer(admin, {
        ownerId: auth.user.id, qid: String(body.qid ?? ''), chosen: String(body.chosen ?? ''), context,
        planId: task?.plan_id ?? await activePlan(admin, auth.user.id), taskId: task?.id, sessionId: task?.session_id, subjectId: task?.subject_id,
      });
      return json(200, r);
    }

    // Trechos oficiais da lei: os citados na questão e os da sessão (só com artigos definidos).
    const lawExcerpts = async (p: PublicQuestion) => {
      let sessionTitle = '', stored: LawRef[] | null = null;
      if (task?.session_id) {
        const { data: ss } = await auth.client.from('study_sessions').select('title, law_refs').eq('id', task.session_id).maybeSingle();
        sessionTitle = ss?.title ?? ''; stored = storedLawRefs(ss?.law_refs);
      }
      const text = [plain(p.enunciado), ...p.alternativas.map((a) => plain(a.texto))].join('\n');
      const own = await ownLaws(admin, auth.user.id);
      const refs: LawRef[] = [...findLawRefs(text, subject?.name ?? '', own), ...(stored ?? findLawRefs(sessionTitle, subject?.name ?? '', own))].filter((r) => r.ranges.length).slice(0, 4);
      const lei: { ref: string; text: string }[] = [];
      for (const r of refs) {
        const law = lawByKey(r.law, own);
        if (!law) continue;
        const { data: norm } = await admin.from('legal_norms').select('id').eq('urn', law.urn).maybeSingle();
        if (!norm) continue;
        const { data: arts } = await admin.from('legal_articles').select('label, num, suffix, text').eq('norm_id', norm.id)
          .or(rangesOrFilter(r.ranges)).order('ord').limit(40);
        const picked = (arts ?? []).filter((a) => inRanges(r.ranges, a.num, a.suffix)).slice(0, 8);
        const texts = articleExcerpts(picked, `${text}\n${sessionTitle}`, 12_000);
        picked.forEach((a, i) => lei.push({ ref: `${law.short}, art. ${a.label}`, text: texts[i]! }));
      }
      return { lei, refs };
    };

    if (body.action === 'mnemonic') {
      const qid = String(body.qid ?? '');
      const { data: q } = await admin.from('qbank_questions').select('payload, gabarito, materia, assunto, mnemonic_id, mnemonic_checked').eq('qid', qid).maybeSingle();
      if (!q) return json(404, { error: 'Questão não encontrada.' });
      const fields = 'id, concept, mnemonic, explanation, items';
      const toCard = async (m: { id: string; concept: string; mnemonic: string; items: { chave: string; significado: string }[] } | null) => {
        if (m) await upsertFlashcard(admin, auth.user.id, 'mnemonic', m.id, `Mnemônico: ${m.concept}`, [m.mnemonic, ...(m.items ?? []).map((i) => `${i.chave} = ${i.significado}`)].join('\n'), task?.plan_id ?? await activePlan(admin, auth.user.id));
      };
      if (q.mnemonic_checked) {
        const m = q.mnemonic_id ? (await admin.from('mnemonics').select(fields).eq('id', q.mnemonic_id).maybeSingle()).data : null;
        await toCard(m);
        return json(200, { mnemonic: m, cached: true });
      }
      const p = q.payload as PublicQuestion;
      const { data: existing } = await admin.from('mnemonics').select('id, concept, mnemonic').eq('materia', q.materia).eq('assunto', q.assunto).limit(12);
      const c = await deps.ai(MnemonicChoice, mnemonicJsonSchema(), mnemonicPrompt({
        enunciado: plain(p.enunciado), alternativas: p.alternativas.map((a) => ({ letra: a.letra, texto: plain(a.texto) })), gabarito: q.gabarito,
        assunto: q.assunto, existing: existing ?? [], law: (await lawExcerpts(p)).lei.map((l) => `[${l.ref}] ${l.text}`),
      }));
      let mnemonicId: string | null = pickExisting(c, (existing ?? []).map((m) => m.id));
      if (!mnemonicId && c.acao === 'criar' && c.mnemonico.trim() && c.conceito.trim()) {
        // Mesmo conceito já criado por outra questão: reaproveita (chave normalizada).
        const key = conceptKey(c.conceito);
        const { data: same } = await admin.from('mnemonics').select('id').eq('concept_key', key).maybeSingle();
        mnemonicId = same?.id ?? (await admin.from('mnemonics').insert({
          concept: c.conceito.slice(0, 200), concept_key: key, materia: q.materia, assunto: q.assunto, mnemonic: c.mnemonico.slice(0, 300),
          explanation: c.explicacao.slice(0, 1000), items: c.itens.slice(0, 15), model, prompt_version: MNEMONIC_PROMPT_VERSION,
        }).select('id').single()).data?.id ?? null;
      }
      await admin.from('qbank_questions').update({ mnemonic_id: mnemonicId, mnemonic_checked: true }).eq('qid', qid);
      await log('qbank_mnemonic', 'ok');
      const m = mnemonicId ? (await admin.from('mnemonics').select(fields).eq('id', mnemonicId).single()).data : null;
      await toCard(m);
      return json(200, { mnemonic: m });
    }

    if (body.action === 'explain') {
      const qid = String(body.qid ?? '');
      const { data: q } = await admin.from('qbank_questions').select('payload, gabarito, explanation').eq('qid', qid).maybeSingle();
      if (!q) return json(404, { error: 'Questão não encontrada.' });
      if (q.explanation) return json(200, { explanation: q.explanation, cached: true });
      const p = q.payload as PublicQuestion;
      const { lei, refs } = await lawExcerpts(p);
      // Questão que fala em súmula, tribunal ou entendimento: as súmulas e teses oficiais ligadas aos artigos entram como
      // fonte (as já escolhidas para o tema primeiro), sem nova chamada à IA para escolher.
      const asksJuris = /s[úu]mula|jurisprud|\bST[FJ]\b|tribuna(l|is) superior|entendimento/i.test([p.enunciado, ...p.alternativas.map((a) => a.texto)].join(' '));
      const juris = asksJuris && refs.length
        ? (await topicJuris(admin, auth.user.id, { banca: p.prova?.banca ?? '', subject: subject?.name ?? p.materia ?? '', title: p.assunto ?? '', refs }, async () => false)
          .catch((e) => { console.error('jurisprudência:', e); return { items: [] }; })).items.slice(0, 8).map((i) => ({ ref: i.label, text: i.text.slice(0, 600) }))
        : [];
      const ex = await deps.ai(Explanation, explanationJsonSchema(), explainPrompt({
        banca: p.prova?.banca ?? '', enunciado: plain(p.enunciado), alternativas: p.alternativas.map((a) => ({ letra: a.letra, texto: plain(a.texto) })),
        gabarito: q.gabarito, textos: p.textos.map(plain), lei, juris, assunto: p.assunto,
        imagens: !!p.anexos?.length || p.alternativas.some((a) => !!a.imagens?.length) || /<img\b/i.test([p.enunciado, ...p.textos, ...p.alternativas.map((a) => a.texto)].join(' ')),
      }), { hedgeMs: EXPLAIN_HEDGE_MS });
      // Só ficam citações que estavam entre os trechos fornecidos.
      const allowed = new Map(lei.map((l) => [normalizeText(l.ref), l.ref]));
      const explanation = { ...ex, artigos: [...new Set(ex.artigos.map((a) => allowed.get(normalizeText(a))).filter((a): a is string => !!a))], fontes: [...lei.map((l) => l.ref), ...juris.map((j) => j.ref)], geradoEm: new Date().toISOString() };
      await admin.from('qbank_questions').update({ explanation, explanation_model: `${model}/${EXPLAIN_PROMPT_VERSION}` }).eq('qid', qid);
      await log('qbank_explain', 'ok');
      return json(200, { explanation });
    }

    if (body.action === 'hint') {
      // Dica em graus: gera todas de uma vez (uma vez por questão), entrega só até o grau pedido e registra o grau usado,
      // que a correção grava na tentativa. O gabarito nunca sai daqui.
      const qid = String(body.qid ?? '');
      const { data: q } = await admin.from('qbank_questions').select('payload, gabarito, hints').eq('qid', qid).maybeSingle();
      if (!q) return json(404, { error: 'Questão não encontrada.' });
      const p = q.payload as PublicQuestion;
      let hints = q.hints ? Hints.safeParse(q.hints).data : undefined;
      if (!hints) {
        hints = await deps.ai(Hints, hintsJsonSchema(), hintsPrompt({
          banca: p.prova?.banca ?? '', enunciado: plain(p.enunciado), alternativas: p.alternativas.map((a) => ({ letra: a.letra, texto: plain(a.texto) })),
          gabarito: q.gabarito, textos: p.textos.map(plain), lei: (await lawExcerpts(p)).lei, assunto: p.assunto,
        }), { quick: true, hedgeMs: HINT_HEDGE_MS });
        await admin.from('qbank_questions').update({ hints, hints_model: `${model}/${HINT_PROMPT_VERSION}` }).eq('qid', qid);
        await log('qbank_hint', 'ok');
      }
      const steps = hintSteps(hints, { gabarito: q.gabarito, alternativas: p.alternativas });
      if (!steps.length) return json(200, { steps: [], total: 0 });
      const level = Math.max(1, Math.min(steps.length, Number(body.level) || 1));
      const { error } = await admin.rpc('note_hint_use', { p_owner: auth.user.id, p_qid: qid, p_level: level });
      if (error) throw new Error(error.message);
      return json(200, { steps: steps.slice(0, level), total: steps.length });
    }

    if (body.action !== 'next') return json(400, { error: 'Ação inválida.' });
    if (!task) return json(400, { error: 'Informe a tarefa.' });
    const count = Math.max(1, Math.min(10, Number(body.count) || 5));
    // Lote previsto (`batch`): o app pede 1 questão para abrir a aba na hora e o resto em segundo plano. O aquecimento e a
    // revisão dos erros do aprofundamento são dimensionados pelo lote, não pela primeira questão.
    const planned = Math.max(count, Math.min(10, Number(body.batch) || count));

    // Revisão semanal: os erros vencidos do caderno deste concurso, do cache, sem créditos. As sessões não intercalam erros:
    // eles esperam por esta tarefa.
    if (task.kind === 'weekly_review' && !mixed) {
      const exclude = Array.isArray(body.exclude) ? (body.exclude as unknown[]).map(String).slice(0, 500) : [];
      const { data: due } = await admin.from('error_book').select('qid').eq('owner_id', auth.user.id).eq('plan_id', task.plan_id).eq('resolved', false)
        .lte('due_on', new Date().toISOString().slice(0, 10)).order('due_on').limit(exclude.length + count);
      const ids = (due ?? []).map((d) => d.qid as string).filter((id) => !exclude.includes(id)).slice(0, count);
      const { data: rows } = ids.length ? await admin.from('qbank_questions').select('qid, payload').in('qid', ids) : { data: [] };
      const byId = new Map((rows ?? []).map((r) => [r.qid as string, r.payload as PublicQuestion]));
      const questions = await withStatus(admin, auth.user.id, ids.map((id) => byId.get(id)).filter((q): q is PublicQuestion => !!q));
      return json(200, { questions, reason: questions.length ? null : exclude.length ? 'fim-revisao' : 'sem-erros' });
    }
    // Nas questões da semana, `from` diz qual tema não rendeu (o app sorteia outro).
    const fromTheme = practiceFrom ? { from: practiceFrom } : {};
    if (!subject) { await log('qbank_fetch', 'ok', missNote('sem-materia')); return json(200, { questions: [], reason: 'sem-materia', ...fromTheme }); }
    mark('tarefa');
    const topics = ((subject.notice_topics ?? []) as { text: string; position: number }[]).sort((a, b) => a.position - b.position).map((t) => t.text);

    // Matéria da disciplina (uma vez) e banca do edital, junto com a sessão da tarefa.
    // Dia de aprofundamento: o tema escolhido na hora (source_session_id) dá o mapa de assuntos, a triagem e o título; as
    // questões são só médias-difíceis a muito difíceis e começam pelos erros do estudante nele.
    const [sm, { data: own }] = await Promise.all([
      ensureSubjectMap(admin, quest, deps, auth.user.id, subject.id, async () => {
        const { data: notice } = await auth.client.from('notices').select('board, organization').eq('id', subject.notice_id).single();
        return { name: subject.name, board: String(notice?.board ?? ''), topics, organization: String(notice?.organization ?? '') };
      }),
      task.session_id
        ? auth.client.from('study_sessions').select('source_session_id, title, position, plan_version_id').eq('id', task.session_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    mark('mapa-materia');
    const deep = !!own && (own.title.startsWith(DEEP_PREFIX) || own.title.startsWith(PRACTICE_PREFIX));
    const sid: string | null = (own?.source_session_id as string | null) ?? task.session_id;
    const diffs = deep ? DEEP_DIFFICULTIES : SESSION_DIFFICULTIES;
    const scope = sid ?? `subject:${subject.id}`;

    // Filtro: assuntos da sessão (uma vez por sessão); em dias de reforço, os assuntos em que o estudante mais erra.
    const sessionFilter = async (): Promise<{ filter: SessionFilter; incidence: Incidence[] | null }> => {
      if (sid) {
        const m = await ensureSessionMap(admin, deps, auth.user.id, sid, sm.materia, async () => {
          const { data: ss } = await auth.client.from('study_sessions').select('title, keyword, topic_ids').eq('id', sid).single();
          const { data: tt } = ss?.topic_ids?.length ? await auth.client.from('notice_topics').select('text').in('id', ss.topic_ids) : { data: [] };
          const { data: n } = await auth.client.from('notices').select('organization').eq('id', subject.notice_id).single();
          return { subject: subject.name, title: ss?.title ?? '', keyword: ss?.keyword ?? '', topics: (tt ?? []).map((t) => t.text), organization: String(n?.organization ?? '') };
        });
        return { filter: m, incidence: m.incidence };
      }
      if (!sm.materia) return { filter: { materia: null, assuntos: [], how: '' }, incidence: null };
      const { data: tries } = await admin.from('question_attempts').select('assunto, correct').eq('owner_id', auth.user.id).eq('subject_id', subject.id).limit(2000);
      const acc = new Map<string, { c: number; t: number }>();
      for (const a of tries ?? []) { const e = acc.get(a.assunto) ?? { c: 0, t: 0 }; e.t++; if (a.correct) e.c++; acc.set(a.assunto, e); }
      let weak = [...acc].filter(([, e]) => e.t >= 3).sort((x, y) => x[1].c / x[1].t - y[1].c / y[1].t).map(([a]) => a).slice(0, 3);
      if (!weak.length) {
        const { data: maps } = await admin.from('qbank_session_maps').select('assuntos').eq('owner_id', auth.user.id).eq('materia', sm.materia).limit(30);
        weak = [...new Set((maps ?? []).flatMap((m) => m.assuntos as string[]))].slice(0, 5);
      }
      return { filter: { materia: sm.materia, assuntos: weak, how: 'reforço' }, incidence: null };
    };
    // Tudo o que só depende da sessão vai junto, em paralelo: cada consulta ao banco leva ~200 ms.
    // Pula o que o estudante já respondeu, em qualquer concurso e lugar (cronograma, aba Questões, simulado); as erradas
    // só voltam nos momentos delas (aquecimento, aprofundamento, revisão semanal). O que ele respondeu nesta sessão define a
    // vez de cada assunto. Triagem de relevância da sessão: o que já foi julgado não é julgado de novo, e o que ficou fora do
    // tema nunca volta. Posições de busca do escopo: lidas de uma vez, para os filtros esgotados não irem ao banco.
    const [fm, { data: notice }, format, carreiras, { data: done }, { data: inPlan }, { data: sess }, { data: rel }, { count: answeredHere }, cursors] = await Promise.all([
      sessionFilter(),
      auth.client.from('notices').select('education_level, role_name, organization, exam_date').eq('id', subject.notice_id).single(),
      ensureBoardFormat(admin, quest, subject.id, sm),
      ensureCarreiras(admin, quest, deps, subject.notice_id),
      admin.from('question_attempts').select('qid, assunto, session_id').eq('owner_id', auth.user.id).eq('subject_id', subject.id).limit(5000),
      admin.from('question_attempts').select('qid').eq('owner_id', auth.user.id).limit(20000),
      sid ? auth.client.from('study_sessions').select('title, keyword, law_refs').eq('id', sid).maybeSingle() : Promise.resolve({ data: null }),
      sid ? admin.from('qbank_relevance').select('qid, assunto, relevant').eq('session_id', sid) : Promise.resolve({ data: [] as { qid: string; assunto: string; relevant: boolean }[] }),
      admin.from('question_attempts').select('id', { count: 'exact', head: true }).eq('owner_id', auth.user.id).eq('task_id', task.id),
      loadCursors(admin, auth.user.id, scope),
    ]);
    const filter = fm.filter;
    let incidence = fm.incidence;
    // Com prova marcada, primeiro a banca do edital e o formato dela. Sem prova marcada (sem data ou já realizada), vale a
    // banca que o estudante disse no questionário; sem ela, nenhuma banca tem prioridade e os formatos se misturam. O formato
    // medido só vale para a banca do edital. As questões da IA seguem o formato medido.
    const scheduled = !!notice?.exam_date && String(notice.exam_date) >= new Date().toISOString().slice(0, 10);
    let banca = sm.banca;
    if (!scheduled) {
      const { data: plan } = await auth.client.from('study_plans').select('active_version_id').eq('id', task.plan_id).maybeSingle();
      const { data: version } = plan?.active_version_id
        ? await auth.client.from('plan_versions').select('inputs').eq('id', plan.active_version_id).maybeSingle()
        : { data: null };
      banca = String((version?.inputs as { board?: string } | null)?.board ?? '').slice(0, 80);
    }
    const anyFormat = !banca || normalizeText(banca) !== normalizeText(sm.banca), tipo = anyFormat ? '' : format;
    mark('mapa-sessao-e-vistas');
    // Órgão, cargo, carreira e escolaridade só entram na busca se rendem nesta matéria (sem eles, cada assunto passa por 2 níveis, não 10).
    const narrow = await ensureNarrowing(admin, quest, subject.id, sm.materia, roleKeyword(String(notice?.role_name ?? '')), String(notice?.education_level ?? ''), orgaoKeyword(String(notice?.organization ?? '')), carreiras);
    mark('estreitamento');
    const allFilters = searchFilters(filter, banca, { ...narrow, format, anyFormat, difficulties: diffs });
    // Sessão sem assunto no banco de questões vai direto para as questões inéditas da IA.
    if (!allFilters.length && !sid) { await log('qbank_fetch', 'ok', missNote('sem-assunto')); return json(200, { questions: [], reason: 'sem-assunto', ...fromTheme }); }

    // Peso de cada assunto: medido uma vez por sessão. Se a medição falhar, divide igual e tenta de novo na próxima busca.
    if (!incidence && allFilters.length) {
      if (sid) {
        try {
          incidence = await measureIncidence((params) => quest.count(params), filter, banca);
          await admin.from('qbank_session_maps').update({ incidence }).eq('session_id', sid);
        } catch { incidence = equalIncidence(filter.assuntos.slice(0, SESSION_ASSUNTOS)); }
      } else incidence = equalIncidence(filter.assuntos);
    }
    mark('incidencia');
    // Assunto sem questão em banca nenhuma ficou fora da medição: nem entra na busca. Filtro já esgotado também não.
    const measured = new Set((incidence ?? []).map((i) => normalizeText(i.assunto)));
    const filters = allFilters.filter((f) => measured.has(normalizeText(f.assunto)) && !cursorExhausted(cursors, f.key));

    const judged = new Set<string>(), rejected = new Set<string>(), verdicts: { assunto: string; relevant: boolean }[] = [];
    if (sess) for (const r of rel ?? []) { judged.add(r.qid); verdicts.push({ assunto: r.assunto, relevant: r.relevant }); if (!r.relevant) rejected.add(r.qid); }
    // Também as que já estão na tela, ainda sem resposta (o app manda em `exclude`).
    const seen = new Set([...(done ?? []).map((d) => d.qid as string), ...(inPlan ?? []).map((d) => d.qid as string), ...(Array.isArray(body.exclude) ? (body.exclude as unknown[]).map(String).slice(0, 500) : []), ...rejected]);
    const served = new Map<string, number>();
    for (const d of done ?? []) if (sid && d.session_id === sid) served.set(normalizeText(d.assunto), (served.get(normalizeText(d.assunto)) ?? 0) + 1);
    // Uma chamada à IA por lote, com raciocínio baixo. Se falhar, as questões passam: o estudo não para por causa da triagem.
    const screen = async (qs: PublicQuestion[]) => {
      const fresh = sess ? qs.filter((q) => !judged.has(q.qid)) : [];
      if (!fresh.length) return qs;
      const bad = new Set<string>();
      await Promise.all(Array.from({ length: Math.ceil(fresh.length / SCREEN_CHUNK) }, async (_, k) => {
        for (const id of await screenChunk(fresh.slice(k * SCREEN_CHUNK, (k + 1) * SCREEN_CHUNK))) bad.add(id);
      }));
      return qs.filter((q) => !bad.has(q.qid));
    };
    // Um bloco da triagem: devolve os ids descartados. Se falhar, todas passam.
    const screenChunk = async (fresh: PublicQuestion[]): Promise<string[]> => {
      try {
        const r = await generateJson({ apiKey, model, schema: RelevanceVerdicts, jsonSchema: relevanceJsonSchema(), thinkingLevel: 'low', timeoutMs: 25_000,
          parts: [{ text: relevancePrompt({ subject: subject.name, title: sess!.title, keyword: sess!.keyword ?? '' },
            fresh.map((q) => ({ id: q.qid, assunto: q.assunto, enunciado: q.enunciado, alternativas: q.alternativas.map((a) => a.texto) }))) }] });
        usage.inputTokens += r.usage.inputTokens; usage.outputTokens += r.usage.outputTokens; usage.thinkingTokens += r.usage.thinkingTokens;
        const bad = rejectedIds(r.data, fresh.map((q) => q.qid));
        await admin.from('qbank_relevance').upsert(fresh.map((q) => ({
          session_id: sid, owner_id: auth.user.id, qid: q.qid, assunto: q.assunto, relevant: !bad.has(q.qid), reason: bad.get(q.qid) ?? '', prompt_version: RELEVANCE_PROMPT_VERSION,
        })));
        for (const q of fresh) { judged.add(q.qid); verdicts.push({ assunto: q.assunto, relevant: !bad.has(q.qid) }); if (bad.has(q.qid)) rejected.add(q.qid); }
        return [...bad.keys()];
      } catch (e) {
        console.error('relevance:', e);
        return [];
      }
    };
    // Geração deixada para depois da resposta (o estudante já tem questão na tela): registrada à parte, com o tempo dela.
    let background: Promise<void> | null = null;
    // background: com questão para mostrar, as inéditas da IA (~55 s) são geradas depois da resposta; o pedido seguinte as
    // reaproveita. Sem nenhuma, o pedido espera: a geração dele ou a de outro pedido do mesmo tema (trava por tema).
    // Jurisprudência como fonte das inéditas: só no nível superior, como na apostila.
    const withJuris = notice?.education_level === 'Superior';
    // refill: só garante estoque (gera um lote em segundo plano se houver menos que REFILL_MIN inéditas guardadas no tema).
    const generated = async (n: number, inBackground: boolean, refill = false): Promise<PublicQuestion[]> => {
      const { data: nt } = await auth.client.from('notices').select('board, role_name, role_duties, structure').eq('id', subject.notice_id).single();
      const cargo = String(nt?.role_name ?? '');
      // Específicas e tema sobre o cargo: as questões de um cargo não servem a outro.
      // Molde da banca do edital (FGV, VUNESP, FCC, CEBRASPE): entra na chave, porque a questão no molde de uma não serve à outra.
      const style = bancaStyle(String(nt?.board ?? ''));
      const theme = generatedTheme(filter.materia ?? subject.name, sess!.title, (subject as { is_core?: boolean }).is_core || roleSpecific({ title: sess!.title, topics: [] }) ? cargo : '', style);
      // Só as da versão atual do prompt: as antigas saíam genéricas demais. Tema que cita artigos de lei conhecida só
      // reaproveita as feitas com o texto oficial (antes de a norma entrar na base, a IA escrevia de memória).
      const grounded = !!storedLawRefs(sess!.law_refs) || findLawRefs(sess!.title, subject.name, await ownLaws(admin, auth.user.id)).some((r) => r.ranges.length);
      const madeAll = async () => {
        let madeQuery = admin.from('qbank_questions').select('payload, gabarito').eq('payload->>ia_tema', theme).eq('payload->>ia_versao', GENERATED_PROMPT_VERSION);
        if (grounded) madeQuery = madeQuery.gt('payload->ia_fontes', 0);
        const { data: made } = await madeQuery.limit(200);
        // As feitas antes da marca de destaque e que falam em termo destacado não têm como ser respondidas: ficam de fora.
        // Questão feita com jurisprudência (nível superior) não serve a quem não a recebe.
        for (const r of made ?? []) madeKeys.set((r.payload as PublicQuestion).qid, String(r.gabarito ?? ''));
        return (made ?? []).map((r) => r.payload as PublicQuestion).filter((q) => !missingMark(q.enunciado) && (withJuris || !((q as { ia_juris?: number }).ia_juris ?? 0)));
      };
      const pick = (all: PublicQuestion[]) => {
        const reuse = all.filter((q) => !seen.has(q.qid)).slice(0, n);
        for (const q of reuse) seen.add(q.qid);
        return reuse;
      };
      const all = await madeAll();
      const unlock = () => admin.from('qbank_generation_locks').delete().eq('theme', theme).then(() => {}, () => {});
      // Geração em segundo plano, registrada à parte, com o tempo dela.
      const track = (job: Promise<unknown>) => {
        const t0 = Date.now();
        background = job.then(() => logUsage(admin, {
          ownerId: auth.user.id, operation: 'qbank_generate', model, promptVersion: GENERATED_PROMPT_VERSION,
          usage: genUsage.inputTokens ? genUsage : null, latencyMs: Date.now() - t0, status: 'ok',
        })).catch(() => {});
      };
      if (refill) {
        if (all.filter((q) => !seen.has(q.qid)).length < REFILL_MIN && await lockTheme(theme)) track(create(all, GENERATED_MAX, genUsage, nt, cargo, theme, style).finally(unlock));
        return [];
      }
      const reuse = pick(all);
      if (reuse.length >= n) return reuse;
      // Outro pedido já gera este tema: com questão na tela, segue sem esperar; sem nenhuma, espera as dele.
      if (!await lockTheme(theme)) {
        if (inBackground || reuse.length) return reuse;
        while (Date.now() - started < GENERATE_BEFORE_MS + GENERATE_TIMEOUT_MS) {
          await new Promise((r) => setTimeout(r, GENERATE_POLL_MS));
          const got = pick(await madeAll());
          if (got.length) return got;
          const { data: lock } = await admin.from('qbank_generation_locks').select('theme').eq('theme', theme).maybeSingle();
          if (!lock) return pick(await madeAll());
        }
        timedOut = true;
        return [];
      }
      if (inBackground) {
        track(create(all, n - reuse.length, genUsage, nt, cargo, theme, style).finally(unlock));
        return reuse;
      }
      // Aluno esperando: só as que faltam, com pedido em dobro; o lote cheio, em paralelo, abastece os próximos pedidos. Se a
      // rápida não render nada, fica com o lote.
      const fill = create(all, GENERATED_MAX, genUsage, nt, cargo, theme, style).finally(unlock);
      track(fill);
      let fresh = await create(all, n - reuse.length, usage, nt, cargo, theme, style, true);
      if (!fresh.length) fresh = (await fill).filter((q) => !seen.has(q.qid));
      fresh = fresh.slice(0, n - reuse.length);
      for (const q of fresh) seen.add(q.qid);
      return [...reuse, ...fresh];
    };
    // Gabarito das inéditas já criadas no tema, para dizer à IA o que já foi cobrado e descartar a que repete a resposta.
    const madeKeys = new Map<string, string>();
    const genUsage: GeminiUsage = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 };
    // Trava do tema: livre, ou presa há mais que o limite da função (pedido que morreu sem soltar).
    const lockTheme = async (theme: string) => {
      const { error } = await admin.from('qbank_generation_locks').insert({ theme });
      if (!error) return true;
      const stale = new Date(Date.now() - LOCK_STALE_MS).toISOString();
      const { data } = await admin.from('qbank_generation_locks').update({ started_at: new Date().toISOString() }).eq('theme', theme).lt('started_at', stale).select('theme');
      return !!data?.length;
    };
    // Gera um lote de inéditas e grava no banco (servem a este pedido, ao próximo e a outros estudantes do mesmo tema).
    // waiting: o aluno espera por estas: exatamente as que faltam (sem o mínimo de 3) e pedido em dobro.
    const create = async (all: PublicQuestion[], missing: number, u: GeminiUsage, nt: { board?: unknown; role_duties?: unknown; structure?: unknown } | null, cargo: string, theme: string, style: BancaStyle, waiting = false): Promise<PublicQuestion[]> => {
      try {
        const { data: ss } = await auth.client.from('study_sessions').select('topic_ids').eq('id', sid).single();
        const { data: tt } = ss?.topic_ids?.length ? await auth.client.from('notice_topics').select('id, text').in('id', ss.topic_ids) : { data: [] };
        const topics = (tt ?? []).sort((a, b) => ss!.topic_ids.indexOf(a.id) - ss!.topic_ids.indexOf(b.id)).map((t) => t.text as string);
        const { law, refs } = await loadLawSources(admin, { title: sess!.title, topics, subject: subject.name, ownerId: auth.user.id, lawRefs: sess!.law_refs });
        // Nível superior: as súmulas e teses que mais caem nos artigos da sessão (a mesma escolha da apostila, em cache
        // compartilhado) entram como fonte das questões.
        const juris: GenJuris[] = withJuris && law.length
          ? (await topicJuris(admin, auth.user.id, { banca: String(nt?.board ?? ''), subject: subject.name, title: sess!.title, refs }, async () => true)
            .catch((e) => { console.error('jurisprudência:', e); return { items: [] }; })).items.filter((i) => i.hot).slice(0, GENERATED_JURIS_MAX)
            .map((i) => ({ ref: i.label, text: i.text.slice(0, 700), court: i.court, kind: i.kind, number: i.number }))
          : [];
        // Apostila completa da sessão (a mesma chave da study-guide): base do conteúdo das questões, quando já existe.
        const { data: guide } = await admin.from('study_guides').select('content')
          .eq('cache_key', guideCacheKey({ depth: 'completa', banca: String(nt?.board ?? ''), subject: subject.name, title: sess!.title, topics, law, cargo })).maybeSingle();
        // Modelos de estilo e nível: as questões reais que a triagem aprovou nesta sessão; sem elas, as do cache nos assuntos
        // dela. As da mesma banca do edital vêm primeiro (o molde em banca-style.ts diz a forma; o exemplo mostra o nível).
        const { data: ok } = await admin.from('qbank_relevance').select('qid').eq('session_id', sid).eq('relevant', true).limit(10);
        const okIds = (ok ?? []).map((r) => r.qid as string).filter((id) => !id.startsWith('ia-'));
        let { data: ex } = okIds.length ? await admin.from('qbank_questions').select('payload, gabarito').in('qid', okIds).limit(10) : { data: [] };
        if (!ex?.length && filter.materia && filter.assuntos.length) {
          ({ data: ex } = await admin.from('qbank_questions').select('payload, gabarito').eq('materia', filter.materia).in('assunto', filter.assuntos).not('qid', 'like', 'ia-%').is('dup_of', null).limit(40));
        }
        const sameBanca = (r: { payload: unknown }) => style !== 'geral' && bancaStyle(String((r.payload as PublicQuestion).prova?.banca ?? '')) === style ? 0 : 1;
        ex = [...(ex ?? [])].sort((a, b) => sameBanca(a) - sameBanca(b)).slice(0, GENERATED_EXAMPLES);
        const examples = (ex ?? []).map((r) => {
          const q = r.payload as PublicQuestion;
          return { enunciado: q.enunciado, alternativas: /certo/i.test(String(q.tipo ?? '')) ? [] : q.alternativas.map((a) => a.texto), gabarito: String(r.gabarito ?? ''), banca: q.prova?.banca ?? '' };
        });
        const alts = (q: PublicQuestion) => /certo/i.test(String(q.tipo ?? '')) ? [] : q.alternativas.map((a) => a.texto);
        // Pelo menos 3 por vez: as que sobram servem ao próximo lote e a outros estudantes.
        const k = Math.min(GENERATED_MAX, waiting ? Math.max(1, missing) : Math.max(3, missing));
        // O que já foi cobrado no tema: as desta versão e banca (all) e as de versões anteriores e de outras bancas do mesmo
        // tema, que a chave nova não enxergava (a v7 repetiu o caso e a resposta de uma questão da v5).
        const { data: older } = await admin.from('qbank_questions').select('qid, payload, gabarito').in('payload->>ia_tema', themeFamily(theme))
          .order('fetched_at', { ascending: false }).limit(120);
        const mine = new Set(all.map((q) => q.qid));
        const prior = (older ?? []).filter((r) => !mine.has(r.qid as string)).map((r) => ({ q: r.payload as PublicQuestion, gab: String(r.gabarito ?? '') }));
        const covered = [...prior.map(({ q, gab }) => ({ q, gab })), ...all.map((q) => ({ q, gab: madeKeys.get(q.qid) ?? '' }))];
        const call = () => generateJson({ apiKey, model, schema: GeneratedQuestions, jsonSchema: generatedJsonSchema(), temperature: 0.5, timeoutMs: GENERATE_TIMEOUT_MS,
          parts: [{ text: generatedPrompt({ banca: String(nt?.board ?? ''), cargo, subject: subject.name, title: sess!.title, keyword: sess!.keyword ?? '',
            law, format, n: k, avoid: covered.slice(-40).map(({ q, gab }) => coveredLine(q.enunciado, alts(q), gab)), examples,
            juris, guide: guide ? guideDigest(guide.content) : '', duties: String(nt?.role_duties ?? ''), otherRoles: ((nt?.structure as { otherRoles?: string[] } | null)?.otherRoles ?? []).map(String) }) }] });
        const r = waiting ? await hedged(call, GENERATE_HEDGE_MS) : await call();
        u.inputTokens += r.usage.inputTokens; u.outputTokens += r.usage.outputTokens; u.thinkingTokens += r.usage.thinkingTokens;
        // Português no molde da banca: cada questão traz o próprio trecho, e a alternativa que cita passagem fora dele derruba a questão.
        const trecho = needsTrecho(style, styleKind(themeKind({ subject: subject.name, title: sess!.title, law }), subject.name, sess!.title));
        const rows = dropRepeated(arrangeBatch(r.data.questoes).filter((q) => !citesUnknownPrecedent(q, juris) && (!trecho || quotesInText({ enunciado: '', alternativas: q.alternativas }, q.enunciado))), covered.map(({ q, gab }) => answerText(q.enunciado, alts(q), gab))).map((q) => toPublic(q, {
          qid: `ia-${crypto.randomUUID()}`, format, materia: filter.materia ?? subject.name, assunto: filter.assuntos[0] ?? sess!.title, theme, year: new Date().getFullYear(), sources: law.length, juris: juris.length, style,
        })).filter((x) => x !== null);
        if (rows.length) await admin.from('qbank_questions').insert(rows.map((x) => ({ qid: x.payload.qid, materia: x.payload.materia, assunto: x.payload.assunto, payload: x.payload, gabarito: x.gabarito })));
        return rows.map((x) => x.payload as unknown as PublicQuestion);
      } catch (e) {
        console.error('generated:', e);
        return [];
      }
    };
    let timedOut = false;
    const result: PublicQuestion[] = [];
    // Começo da tarefa (nada respondido nela e nada na tela): no aprofundamento, os erros do tema; nas demais sessões,
    // aquecimento com questões da sessão anterior da matéria (recordar antes do conteúdo novo).
    const fresh = !answeredHere && !(Array.isArray(body.exclude) && body.exclude.length);
    const replay = async (sessionId: string, n: number, warmup: boolean) => {
      const { data: tries } = await admin.from('question_attempts').select('qid, correct, created_at').eq('owner_id', auth.user.id).eq('session_id', sessionId).order('created_at', { ascending: false }).limit(200);
      const last = new Map<string, boolean>();
      for (const t of tries ?? []) if (!last.has(t.qid)) last.set(t.qid, t.correct);
      // Erradas primeiro (a última resposta foi errada); no aquecimento, completa com as acertadas.
      const ids = [...[...last].filter(([, ok]) => !ok).map(([q]) => q), ...(warmup ? [...last].filter(([, ok]) => ok).map(([q]) => q).reverse() : [])].slice(0, n);
      if (!ids.length) return [];
      const { data: rows } = await admin.from('qbank_questions').select('qid, payload').in('qid', ids);
      const byId = new Map((rows ?? []).map((r) => [r.qid as string, r.payload as PublicQuestion]));
      return ids.map((id) => byId.get(id)).filter((q): q is PublicQuestion => !!q).map((q) => (warmup ? { ...q, warmupOf: sessionId } : q));
    };
    if (fresh && task.kind === 'theory' && sid) {
      if (deep && own?.source_session_id) result.push(...await replay(sid, Math.ceil(planned / 2), false));
      else if (!deep && own && planned >= 4) {
        // Parte 2 em diante de um tema: recorda a parte anterior (a base do conteúdo de hoje), com mais questões.
        const part = partOf(own.title);
        let prevId: string | undefined;
        if (part && part.part > 1) {
          const { data: siblings } = await auth.client.from('study_sessions').select('id, title').eq('plan_version_id', own.plan_version_id)
            .eq('subject_id', subject.id).lt('position', own.position).order('position', { ascending: false }).limit(20);
          prevId = (siblings ?? []).find((s) => isNextPart(s.title as string, own.title))?.id as string | undefined;
        }
        if (!prevId) {
          // A sessão concluída mais recente da matéria, antes desta na ordem do plano.
          const { data: doneTasks } = await auth.client.from('tasks').select('session_id').eq('plan_id', task.plan_id).eq('subject_id', subject.id)
            .eq('kind', 'theory').not('done_at', 'is', null).not('session_id', 'is', null).limit(500);
          const doneIds = [...new Set((doneTasks ?? []).map((t) => t.session_id as string))];
          const { data: prev } = doneIds.length
            ? await auth.client.from('study_sessions').select('id').in('id', doneIds).lt('position', own.position).order('position', { ascending: false }).limit(1)
            : { data: [] };
          prevId = (prev?.[0] as { id?: string } | undefined)?.id;
        }
        const warm = part && part.part > 1 ? Math.min(PART_WARMUP_QUESTIONS, Math.floor(planned / 2)) : WARMUP_QUESTIONS;
        if (prevId) result.push(...await replay(prevId, warm, true));
      }
      for (const q of result) seen.add(q.qid);
    }
    const opening = result.length;
    mark('aquecimento');
    // Banco sem mais nada no tema para este pedido (sem assunto vivo ou busca vazia): libera a IA sem a proporção.
    let apiDry = false;
    // Até 3 rodadas: as questões descartadas pela triagem são repostas no mesmo pedido.
    // Assunto que trouxe muito descarte nesta sessão deixa de ser comprado (prunedAssuntos); sem assunto bom, vai para o plano B.
    for (let round = 0; round < RELEVANCE_ROUNDS && result.length < count && !timedOut; round++) {
      const pruned = prunedAssuntos(verdicts);
      const live = filters.filter((f) => !pruned.has(normalizeText(f.assunto)));
      const liveIncidence = (incidence ?? []).filter((i) => !pruned.has(normalizeText(i.assunto)));
      if (!live.length || !liveIncidence.length) { apiDry = true; break; }
      const need = count - result.length;
      const out: QuestQuestion[] = [];
      // Traz até `limit` questões no total, das mais recentes para as mais antigas.
      const take = async (f: (typeof live)[number], limit: number) => {
        if (out.length >= limit) return;
        const elapsed = Date.now() - started;
        if (elapsed > HARD_LIMIT_MS || ((out.length || result.length) && elapsed > SOFT_LIMIT_MS)) { timedOut = true; return; }
        const before = out.length;
        out.push(...await takeNewest(admin, quest, auth.user.id, scope, f.key, f.params, limit - out.length, (q) => !seen.has(q.id) && !out.some((o) => o.id === q.id), cursors));
        mark(`api:${f.key}:${out.length - before}`);
      };
      // Cada assunto busca a sua parte em duas passadas: primeiro só a banca do edital (as já compradas, sem créditos, e
      // depois a API), em todos os assuntos; só o que faltar vem das outras bancas (cache, depois API). O que ainda faltar
      // vem de qualquer assunto com questões.
      const wanted = new Map<string, number>();
      for (const a of planPicks(liveIncidence, served, need)) wanted.set(a, (wanted.get(a) ?? 0) + 1);
      const cached: PublicQuestion[] = [];
      const isNewCached = (id: string) => !seen.has(id) && !cached.some((c) => c.qid === id);
      // Com triagem, o cache traz sobra (sem créditos): o descarte não obriga outra rodada.
      const extra = (n: number) => (sess ? cacheWant(n) : n);
      // A dificuldade alterna a cada questão e continua de onde parou na sessão.
      let turn = [...served.values()].reduce((a, b) => a + b, 0);
      // Antes de tudo, o banco próprio: as da banca do edital e depois as das outras, sem filtro de dificuldade (a dele é
      // estimada). Só o que faltar vem da Quest (cache e API), com a dificuldade da sessão; por último, a IA.
      const ownOf = (assunto: string, n: number) => fromCache(admin, { materia: materiaOf(filter, assunto)!, assunto, tipo, minAno: recentMinYear(materiaOf(filter, assunto)), preferBanca: banca, fonte: 'propria' }, n, isNewCached);
      if (round === 0 && !mixed) {
        // Todas as do banco próprio nos assuntos vivos da sessão, de uma vez (em paralelo), intercaladas pelo peso do assunto.
        const assuntos = liveIncidence.map((i) => i.assunto);
        const per = Math.max(Math.ceil(OWN_POOL / Math.max(1, assuntos.length)), ...[...wanted.values()].map(extra));
        const lists = await Promise.all(assuntos.map((a) => ownOf(a, per)));
        const pool: PublicQuestion[] = [];
        for (let k = 0; pool.length < OWN_POOL && lists.some((l) => l.length > k); k++) for (const l of lists) if (l[k] && pool.length < OWN_POOL && isNewCached(l[k]!.qid)) pool.push(l[k]!);
        cached.push(...pool);
        mark(`cache:propria:${pool.length}`);
        if (pool.length >= need) for (const a of wanted.keys()) wanted.set(a, 0);
        else for (const [a, n] of wanted) wanted.set(a, Math.max(0, n - pool.filter((q) => normalizeText(q.assunto) === normalizeText(a)).length));
      } else {
        for (const [assunto, n] of wanted) {
          if (n <= 0) continue;
          const got = await ownOf(assunto, extra(n));
          cached.push(...got);
          mark(`cache:propria:${got.length}`);
          wanted.set(assunto, Math.max(0, n - got.length));
        }
      }
      for (const board of banca ? [true, false] : [false]) {
        for (const [assunto, n] of wanted) {
          if (n <= 0 || timedOut) continue;
          const got = await fromCache(admin, { materia: materiaOf(filter, assunto)!, assunto, dificuldades: diffs, tipo, minAno: recentMinYear(materiaOf(filter, assunto)), preferOrgao: narrow.orgao, preferCarreiras: carreiras, fonte: 'quest', ...(board ? { banca } : { preferBanca: banca }) }, extra(n), isNewCached);
          cached.push(...got);
          mark(`cache:${board ? 'banca' : 'outras'}:${got.length}`);
          let left = Math.max(0, n - got.length);
          const fs = live.filter((x) => x.assunto === assunto && x.board === board);
          for (; left > 0 && fs.length && !timedOut; left--, turn++) {
            const before = out.length;
            for (const f of inTurn(fs, turn)) await take(f, before + 1);
            if (out.length === before) break;
          }
          wanted.set(assunto, left);
        }
      }
      const short = [...wanted.values()].reduce((a, b) => a + b, 0);
      if (short > 0) for (const f of inTurn(live, turn)) await take(f, out.length + short);
      // No lote, primeiro as questões da banca do edital; entre elas, as que caíram em mais provas.
      const board = normalizeText(banca);
      // A questão pode ter caído em várias provas: conta qualquer uma da banca (no cache só fica a primeira).
      const boardIds = new Set(out.filter((q) => q.provas?.some((p) => normalizeText(p.banca) === board)).map((q) => q.id));
      const ofBoard = (q: PublicQuestion) => Number(!!board && (boardIds.has(q.qid) || normalizeText(q.prova?.banca ?? '') === board));
      out.sort((a, b) => (b.provas?.length ?? 0) - (a.provas?.length ?? 0));
      const found = [...cached, ...out.slice(0, Math.max(0, need - cached.length)).map(publicQuestion)].sort((a, b) => ofBoard(b) - ofBoard(a));
      if (!found.length) { apiDry = !timedOut; break; }
      for (const q of found) { seen.add(q.qid); served.set(normalizeText(q.assunto), (served.get(normalizeText(q.assunto)) ?? 0) + 1); }
      result.push(...await screen(found));
      mark(`triagem:${found.length}`);
    }
    // Plano B: questões inéditas da IA, reaproveitadas entre estudantes com o mesmo tema. Com o banco ainda rendendo no tema,
    // no máximo 1 da IA para cada 3 reais na sessão (respondidas, na tela e deste lote; o aquecimento não conta), também no
    // começo dela. Banco esgotado no tema (sem estourar o tempo): a IA completa. Nada para mostrar: 1 da IA (generatedRoom).
    const sessionQids = [
      ...(done ?? []).filter((d) => sid && d.session_id === sid).map((d) => d.qid as string),
      ...(Array.isArray(body.exclude) ? (body.exclude as unknown[]).map(String).slice(0, 500) : []),
      ...result.slice(opening).map((q) => q.qid),
    ];
    const room = generatedRoom({ missing: count - result.length, sessionQids: [...new Set(sessionQids)], apiDry: apiDry && !timedOut, empty: !result.length });
    if (sess && room > 0 && Date.now() - started < GENERATE_BEFORE_MS) { result.push(...await generated(room, result.length > 0)); mark(`ia:${room}`); }
    // Banco esgotado no tema: o próximo lote da IA já sai agora, enquanto o aluno responde estas (antes, o pedido seguinte
    // esperava a geração inteira).
    if (sess && apiDry && !timedOut && result.length && !background && Date.now() - started < GENERATE_BEFORE_MS) { await generated(0, true, true); mark('ia:estoque'); }
    // O registro de uso fica para depois da resposta: o estudante não espera por ele.
    EdgeRuntime.waitUntil(log('qbank_fetch', 'ok', result.length ? undefined : missNote(timedOut ? 'demorou' : 'esgotado-dificeis')).catch(() => {}));
    if (background) EdgeRuntime.waitUntil(background);
    // As questões do começo da tarefa (aquecimento, erros do tema) vêm todas, mesmo pedindo 1: saem do banco, na hora, e não
    // voltariam depois, porque o pedido seguinte já não é o começo da tarefa. As que sobraram do cache (já triadas, sem
    // créditos) vêm junto até o lote previsto: são as próximas, sem outra ida ao servidor.
    // As do banco próprio vêm todas (não gastam créditos nem voltam a ser buscadas).
    const cut = Math.max(planned, opening);
    const sent = await withStatus(admin, auth.user.id, [...result.slice(0, cut), ...result.slice(cut).filter((q) => q.qid.startsWith(OWN_PREFIX))]);
    const batch = practiceFrom ? sent.map((q) => ({ ...q, fromSession: practiceFrom })) : sent;
    mark('fim');
    return json(200, { questions: batch, filter: { materia: filter.materia, assuntos: filter.assuntos, how: filter.how }, reason: batch.length ? null : timedOut ? 'demorou' : 'esgotado-dificeis', ...fromTheme, ...(body.debug ? { timing: marks } : {}) });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await log(body.action === 'explain' ? 'qbank_explain' : body.action === 'hint' ? 'qbank_hint' : body.action === 'mnemonic' ? 'qbank_mnemonic' : 'qbank_fetch', 'error', message).catch(() => {});
    return json(502, { error: questFailure(message, 'Não foi possível buscar as questões agora.'), detail: message.slice(0, 300) });
  }
});
