// Edge Function "practice": prática fora do cronograma.
//   {action:'filters', kind:'geral'|'materias'|'assuntos'|'bancas', q?, materia?} → listas de filtros (gratuitas)
//   {action:'search', filters:{materia, assuntos?: string[] (qualquer um; ou assunto), banca?, ano?, dificuldade?, orgao?, cargo?, tipo?, onlyNew?, fonte?}, count}
//   {action:'by_id', qid}              → uma questão pelo id da API (do cache, se já veio; sem gabarito)
//   {action:'review', count}           → questões do caderno de erros que vencem hoje (do cache, sem créditos)
//   {action:'theme_errors', sessionId} → até 5 questões erradas (ou acertadas com dica) da sessão de estudo, ainda no caderno
//                                         de erros, as mais erradas primeiro, sem olhar a data (do cache, sem créditos)
//   {action:'loose_errors', subjectId?} → até 5 erros soltos (simulado, questões avulsas, semana: fora das sessões que têm
//                                         revisão de tema), da matéria ou de todas, os mais errados primeiro, sem olhar a data
//   {action:'simulado_coverage', planId, size?} → quanto do edital já foi estudado e o escopo recomendado
//   {action:'simulado_create', kind:'concurso'|'custom', planId?, taskId?, size?, scope?: 'estudado'|'edital', subjects?, banca?, tipo?, timed, minutes?}
//   {action:'simulado_get', id} · {action:'simulado_finish', id}
// Questões livres, revisão e simulados entram no histórico com contexto próprio, no concurso ativo do estudante.
import type { GeminiUsage } from '../../../shared/ai/gemini.ts';
import { normalizeText } from '../../../shared/ai/notice.ts';
import { QuestClient, type QuestQuestion } from '../../../shared/qbank/client.ts';
import { genericSubject } from '../../../shared/qbank/materias.ts';
import { interleave, mapSubject, MEDIUM_OR_HARD, withSubtopics, pickBoard, QMAP_PROMPT_VERSION, recentMinYear, SESSION_DIFFICULTIES } from '../../../shared/qbank/map.ts';
import { adminClient, CORS, json, logUsage, requireUser } from '../_shared/http.ts';
import { isDeepTitle } from '../../../shared/domain/priority.ts';
import { chooseScope, examCoverage, FULL_COVERAGE, studiedCounts, type SimuladoScope } from '../../../shared/domain/simulado-scope.ts';
import { activePlan, cacheQuestions, ensureCarreiras, ensureSessionMap, fromCache, mapDeps, publicQuestion, questFailure, recordAnswer, takeNewest, withStatus, type PublicQuestion } from '../_shared/qbank.ts';

const MAX_FREE_ASSUNTOS = 10;
// Sessões concluídas sem mapa de assuntos (questões nunca abertas) mapeadas pela IA ao montar um simulado.
const MAX_NEW_SESSION_MAPS = 12;
const shuffle = <T>(a: T[]) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; } return a; };
const PARAM_ORDER = ['materia', 'assunto', 'banca', 'ano', 'orgao', 'cargo', 'tipo', 'dificuldade'];
const str = (v: unknown, n = 160) => String(v ?? '').trim().slice(0, n);
const hash = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0; return h.toString(36); };
// "mínimo de 50% de acertos" → 50.
const minPctOf = (rule: string) => { const m = /(\d{1,3})\s*%/.exec(rule ?? ''); return m ? Math.min(100, Number(m[1])) : /metade/i.test(rule ?? '') ? 50 : 0; };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Método não permitido.' });
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  const body = await req.json().catch(() => ({}));
  const admin = adminClient(), quest = new QuestClient(Deno.env.get('QUEST_API_KEY') ?? '');
  const usage: GeminiUsage = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 }, started = Date.now();
  const log = (operation: string, status: 'ok' | 'error', error?: string) => logUsage(admin, {
    ownerId: auth.user.id, operation, model: usage.inputTokens ? (Deno.env.get('GEMINI_MODEL') || 'gemini-3.8-flash') : 'quest-api', promptVersion: QMAP_PROMPT_VERSION,
    usage: usage.inputTokens ? usage : null, latencyMs: Date.now() - started, status, error, credits: quest.credits,
  });

  // Busca `count` questões inéditas para o estudante, das mais recentes para as mais antigas (não repete entre sessões).
  const fetchFresh = (scope: string, params: Record<string, string>, count: number, seen: Set<string>) =>
    takeNewest(admin, quest, auth.user.id, scope, hash(JSON.stringify(params)), params, count, (q) => !seen.has(q.id));
  // Questões já vistas no concurso ativo: em outro concurso, a mesma questão pode voltar.
  const seenQids = async () => {
    const plan = await activePlan(admin, auth.user.id);
    let q = admin.from('question_attempts').select('qid').eq('owner_id', auth.user.id).limit(20000);
    q = plan ? q.eq('plan_id', plan) : q.is('plan_id', null);
    return new Set(((await q).data ?? []).map((d) => d.qid as string));
  };

  // Estrutura da prova do edital e o quanto dela já foi estudado: blocos (com nota mínima), questões de cada disciplina no
  // tamanho escolhido e, de cada uma, as sessões de teoria do plano ativo e as concluídas (de qualquer versão do plano;
  // aprofundamentos não contam como conteúdo novo).
  const examLayout = async (planIdIn: string, size: unknown) => {
    const { data: plan } = await auth.client.from('study_plans').select('id, notice_id').eq('id', planIdIn).maybeSingle();
    if (!plan) return null;
    // Sessões em vigor: depois de reorganizar, a versão ativa não tem sessões próprias.
    const { data: sessionVersion } = await auth.client.rpc('plan_session_version', { p_plan: plan.id });
    const [{ data: notice }, { data: subs }, { data: sessions }, { data: doneTasks }] = await Promise.all([
      auth.client.from('notices').select('board, role_name, organization, total_questions, structure, education_level').eq('id', plan.notice_id).single(),
      auth.client.from('notice_subjects').select('id, name, block, questions, weight, notice_topics(text)').eq('notice_id', plan.notice_id).order('position'),
      sessionVersion
        ? auth.client.from('study_sessions').select('subject_id, title').eq('plan_version_id', sessionVersion).limit(5000)
        : Promise.resolve({ data: [] as { subject_id: string; title: string }[] }),
      auth.client.from('tasks').select('subject_id, session_id').eq('plan_id', plan.id).eq('kind', 'theory').not('done_at', 'is', null).not('session_id', 'is', null).limit(5000),
    ]);
    const totals = new Map<string, number>(), done = new Map<string, Set<string>>();
    for (const s of sessions ?? []) if (!isDeepTitle(s.title)) totals.set(s.subject_id, (totals.get(s.subject_id) ?? 0) + 1);
    for (const t of doneTasks ?? []) if (t.subject_id && t.session_id) done.set(t.subject_id, (done.get(t.subject_id) ?? new Set()).add(t.session_id));
    const structure = (notice?.structure ?? {}) as { blocks?: { name: string; questions: number; rule: string }[] };
    const list = (subs ?? []) as { id: string; name: string; block: string; questions: number; weight: number; notice_topics: { text: string }[] }[];
    const groups = structure.blocks?.length ? structure.blocks : [{ name: 'Prova', questions: notice?.total_questions || list.length * 5, rule: '' }];
    const total = groups.reduce((a, g) => a + g.questions, 0) || 1, factor = size === 'reduzido' ? Math.min(1, 30 / total) : 1;
    const layout = groups.map((g) => {
      const inBlock = list.filter((s) => normalizeText(s.block) === normalizeText(g.name) || (groups.length === 1));
      const fixed = inBlock.reduce((a, s) => a + (s.questions || 0), 0), loose = inBlock.filter((s) => !s.questions);
      return {
        name: g.name, minPct: minPctOf(g.rule),
        subjects: inBlock.map((s) => {
          const n = s.questions || Math.max(1, Math.round(Math.max(0, g.questions - fixed) / Math.max(1, loose.length)));
          const ids = [...(done.get(s.id) ?? [])];
          return { sub: s, count: Math.max(1, Math.round(n * factor)), total: totals.get(s.id) ?? 0, done: ids.length, doneIds: ids };
        }),
      };
    }).filter((b) => b.subjects.length);
    const coverage = examCoverage(layout.flatMap((b) => b.subjects.map((s) => ({ key: s.sub.id, count: s.count, total: s.total, done: s.done }))));
    return { plan, notice, layout, coverage };
  };

  // Questões dos assuntos já estudados: primeiro as já compradas (sem créditos), um assunto de cada vez; faltando, busca
  // poucas de cada assunto, para a prova passar por muitos deles. Escolaridade e banca do edital primeiro.
  const studiedQuestions = async (pairs: { materia: string; assunto: string }[], count: number, seen: Set<string>, o: { banca: string; tipo: string; level: string; carreiras: string[] }) => {
    const out: string[] = [], pools = new Map<string, string[]>(), byMateria = new Map<string, string[]>();
    for (const p of pairs) byMateria.set(p.materia, [...(byMateria.get(p.materia) ?? []), p.assunto]);
    for (const [materia, assuntos] of byMateria) {
      const cached = await fromCache(admin, { materia, assuntos, tipo: o.tipo || undefined, minAno: recentMinYear(materia) || undefined, preferBanca: o.banca, preferCarreiras: o.carreiras }, Math.min(300, count * 4), (id) => !seen.has(id));
      for (const q of cached) { const k = `${materia}>${q.assunto}`; pools.set(k, [...(pools.get(k) ?? []), q.qid]); }
    }
    const queues = shuffle([...pools.values()]);
    while (out.length < count && queues.some((q) => q.length)) {
      for (const q of queues) {
        if (out.length >= count) break;
        const id = q.shift();
        if (id && !seen.has(id)) { seen.add(id); out.push(id); }
      }
    }
    const tries = pairs.slice(0, count + 10);
    for (const [i, p] of tries.entries()) {
      const left = count - out.length;
      if (left <= 0) break;
      const want = Math.ceil(left / (tries.length - i)), minYear = recentMinYear(p.materia);
      const base: Record<string, string> = { materia: p.materia, assunto: p.assunto, ...(o.tipo ? { tipo: o.tipo } : {}) };
      const dated = minYear ? [minYear + 1, minYear].map((ano) => ({ ...base, ano: String(ano) })) : [base];
      const places = o.banca ? [...dated.map((x) => ({ ...x, banca: o.banca })), ...dated] : dated;
      let got = 0;
      for (const params of [...(o.level ? places.map((x) => ({ ...x, nivel_escolaridade: o.level })) : []), ...places]) {
        if (got >= want) break;
        for (const q of await fetchFresh('simulado', params, want - got, seen)) { seen.add(q.id); out.push(q.id); got++; }
      }
    }
    return out;
  };

  try {
    if (body.action === 'filters') {
      if (body.kind === 'geral') return json(200, { data: await quest.geral() });
      if (body.kind === 'bancas') return json(200, { items: await quest.bancas(str(body.q, 60)) });
      if (body.kind === 'materias') return json(200, { items: await quest.materias(str(body.q, 80), 20) });
      if (body.kind === 'assuntos') {
        const materia = str(body.materia, 200);
        if (!materia) return json(400, { error: 'Escolha a matéria.' });
        const deps = mapDeps(admin, quest, usage);
        const all = await deps.assuntosOf(materia), q = normalizeText(str(body.q, 80));
        return json(200, { items: (q ? all.filter((a) => normalizeText(a).includes(q)) : all).slice(0, 300) });
      }
      return json(400, { error: 'Filtro inválido.' });
    }

    if (body.action === 'search') {
      const f = body.filters ?? {};
      const params: Record<string, string> = {};
      for (const k of ['materia', 'banca', 'ano', 'orgao', 'cargo', 'tipo'] as const) if (str(f[k], 200)) params[k] = str(f[k], 200);
      // Vários assuntos valem como OU. A Quest API filtra um assunto por busca: o pedido é dividido entre eles.
      const chosen = [...new Set((Array.isArray(f.assuntos) ? f.assuntos as unknown[] : [f.assunto]).map((a) => str(a, 200)).filter(Boolean))].slice(0, MAX_FREE_ASSUNTOS);
      if (Number(f.dificuldade) >= 1 && Number(f.dificuldade) <= 5) params.dificuldade = String(Number(f.dificuldade));
      if (!params.materia) return json(400, { error: 'Escolha ao menos a matéria.' });
      // Subtemas ("Prescrição" → "Prescrição da Pretensão Punitiva"...): todos no banco local, que não gasta créditos; na
      // Quest API, depois dos escolhidos e até o máximo de sempre. Sem a lista (API fora), só os escolhidos.
      const allAssuntos = chosen.length ? await mapDeps(admin, quest, usage).assuntosOf(params.materia).catch(() => [] as string[]) : [];
      const cacheAssuntos = withSubtopics(chosen, allAssuntos, 60);
      const assuntos = cacheAssuntos.slice(0, Math.max(chosen.length, MAX_FREE_ASSUNTOS));
      const count = Math.max(1, Math.min(20, Number(body.count) || 10));
      const seen = f.onlyNew === false ? new Set<string>() : await seenQids();
      // As que já estão na tela voltam fora; depois, as já compradas que servem ao filtro, sem créditos.
      for (const id of Array.isArray(body.exclude) ? (body.exclude as unknown[]).map(String).slice(0, 500) : []) seen.add(id);
      // fonte: 'propria' = só o banco próprio (apiQuestoes), sem ir à API; 'quest' = só a Quest API; vazio = as duas.
      const fonte = f.fonte === 'propria' || f.fonte === 'quest' ? f.fonte as 'propria' | 'quest' : undefined;
      const cached = await fromCache(admin, {
        materia: params.materia, assuntos: cacheAssuntos, banca: params.banca, tipo: params.tipo, ano: params.ano, orgao: params.orgao, cargo: params.cargo,
        dificuldades: f.dificuldade === MEDIUM_OR_HARD ? SESSION_DIFFICULTIES : params.dificuldade ? [params.dificuldade] : undefined, fonte,
      }, count, (id) => !seen.has(id));
      for (const c of cached) seen.add(c.qid);
      const toBuy = fonte === 'propria' ? 0 : count - cached.length;
      // A API só aceita um assunto e uma dificuldade por busca: divide o pedido entre as combinações, a que faltar passa
      // para as seguintes, e o resultado vem intercalado (um de cada assunto por vez).
      const { dificuldade: _d, ...base } = params;
      const diffs = f.dificuldade === MEDIUM_OR_HARD ? SESSION_DIFFICULTIES : [params.dificuldade];
      // Chaves na ordem de sempre: o cursor salvo de cada filtro é o hash deste objeto.
      const ordered = (v: Record<string, string | undefined>) => Object.fromEntries(PARAM_ORDER.filter((k) => v[k]).map((k) => [k, v[k]!]));
      const variants = (assuntos.length ? assuntos : [undefined]).flatMap((assunto) => diffs.map((dificuldade) => ordered({ ...base, assunto, dificuldade })));
      const lists: QuestQuestion[][] = [];
      let left = toBuy;
      for (const [i, v] of variants.entries()) {
        if (left <= 0) break;
        const got = await fetchFresh('free', v, Math.ceil(left / (variants.length - i)), seen);
        for (const q of got) seen.add(q.id);
        lists.push(got);
        left -= got.length;
      }
      const items = interleave(lists);
      await log('qbank_free', 'ok');
      const questions = [...cached, ...items.map(publicQuestion)];
      return json(200, { questions: await withStatus(admin, auth.user.id, questions), reason: questions.length ? null : 'esgotado' });
    }

    if (body.action === 'by_id') {
      const qid = str(body.qid, 40);
      if (!/^[\w-]+$/.test(qid)) return json(200, { questions: [], reason: 'id-inexistente' });
      const { data: cached } = await admin.from('qbank_questions').select('payload').eq('qid', qid).maybeSingle();
      if (cached) return json(200, { questions: await withStatus(admin, auth.user.id, [cached.payload as PublicQuestion]), reason: null });
      const q = await quest.questao(qid);
      await log('qbank_free', 'ok');
      if (!q) return json(200, { questions: [], reason: 'id-inexistente' });
      // Sem gabarito não há como corrigir; anulada fica de fora como nas demais buscas.
      if (!q.gabarito || q.anulada) return json(200, { questions: [], reason: 'id-indisponivel' });
      await cacheQuestions(admin, [q]);
      return json(200, { questions: await withStatus(admin, auth.user.id, [publicQuestion(q)]), reason: null });
    }

    if (body.action === 'review') {
      const count = Math.max(1, Math.min(30, Number(body.count) || 10));
      const plan = await activePlan(admin, auth.user.id);
      let dueQuery = admin.from('error_book').select('qid, stage, wrong_count, due_on').eq('owner_id', auth.user.id).eq('resolved', false);
      dueQuery = plan ? dueQuery.eq('plan_id', plan) : dueQuery.is('plan_id', null);
      const { data: due } = await dueQuery
        .lte('due_on', new Date().toISOString().slice(0, 10)).order('due_on').limit(count);
      const qids = (due ?? []).map((d) => d.qid);
      const { data: qs } = qids.length ? await admin.from('qbank_questions').select('qid, payload').in('qid', qids) : { data: [] };
      const byId = new Map((qs ?? []).map((q) => [q.qid, q.payload as PublicQuestion]));
      return json(200, { questions: await withStatus(admin, auth.user.id, qids.map((id) => byId.get(id)).filter((q): q is PublicQuestion => !!q)), stages: Object.fromEntries((due ?? []).map((d) => [d.qid, { stage: d.stage, wrong: d.wrong_count }])) });
    }

    // Erros de um tema, para a revisão do tema na tela Revisões: a sessão da última tentativa errada liga a questão ao tema.
    if (body.action === 'theme_errors') {
      const sessionId = str(body.sessionId, 40);
      const plan = await activePlan(admin, auth.user.id);
      if (!plan || !/^[\w-]+$/.test(sessionId)) return json(200, { questions: [] });
      const { data: att } = await admin.from('question_attempts').select('qid').eq('owner_id', auth.user.id).eq('plan_id', plan).eq('session_id', sessionId)
        .or('correct.eq.false,hint_level.gt.0').limit(500);
      const seen = [...new Set((att ?? []).map((a) => a.qid as string))];
      if (!seen.length) return json(200, { questions: [] });
      const { data: book } = await admin.from('error_book').select('qid, wrong_count').eq('owner_id', auth.user.id).eq('plan_id', plan).eq('resolved', false)
        .in('qid', seen).order('wrong_count', { ascending: false }).limit(5);
      const qids = (book ?? []).map((b) => b.qid as string);
      const { data: qs } = qids.length ? await admin.from('qbank_questions').select('qid, payload').in('qid', qids) : { data: [] };
      const byId = new Map((qs ?? []).map((q) => [q.qid, q.payload as PublicQuestion]));
      return json(200, { questions: await withStatus(admin, auth.user.id, qids.map((id) => byId.get(id)).filter((q): q is PublicQuestion => !!q)) });
    }

    // Erros que não entram na revisão de nenhum tema: as tentativas fora das sessões de teoria com revisão.
    if (body.action === 'loose_errors') {
      const subjectId = str(body.subjectId, 40);
      const plan = await activePlan(admin, auth.user.id);
      if (!plan || (subjectId && !/^[\w-]+$/.test(subjectId))) return json(200, { questions: [] });
      let attQ = admin.from('question_attempts').select('qid, session_id').eq('owner_id', auth.user.id).eq('plan_id', plan)
        .or('correct.eq.false,hint_level.gt.0').order('created_at', { ascending: false }).limit(2000);
      if (subjectId) attQ = attQ.eq('subject_id', subjectId);
      const [{ data: att }, { data: revs }] = await Promise.all([
        attQ, admin.from('theory_reviews').select('session_id').eq('owner_id', auth.user.id).eq('plan_id', plan).limit(5000),
      ]);
      const themed = new Set((revs ?? []).map((r) => r.session_id as string));
      const inTheme = new Set((att ?? []).filter((a) => a.session_id && themed.has(a.session_id as string)).map((a) => a.qid as string));
      const seen = [...new Set((att ?? []).map((a) => a.qid as string))].filter((q) => !inTheme.has(q)).slice(0, 300);
      if (!seen.length) return json(200, { questions: [] });
      const { data: book } = await admin.from('error_book').select('qid, wrong_count').eq('owner_id', auth.user.id).eq('plan_id', plan).eq('resolved', false)
        .in('qid', seen).order('wrong_count', { ascending: false }).limit(5);
      const qids = (book ?? []).map((b) => b.qid as string);
      const { data: qs } = qids.length ? await admin.from('qbank_questions').select('qid, payload').in('qid', qids) : { data: [] };
      const byId = new Map((qs ?? []).map((q) => [q.qid, q.payload as PublicQuestion]));
      return json(200, { questions: await withStatus(admin, auth.user.id, qids.map((id) => byId.get(id)).filter((q): q is PublicQuestion => !!q)) });
    }

    if (body.action === 'simulado_coverage') {
      const ex = await examLayout(str(body.planId, 40), body.size);
      if (!ex) return json(404, { error: 'Plano não encontrado.' });
      return json(200, {
        coverage: ex.coverage, scope: chooseScope(ex.coverage), full: FULL_COVERAGE,
        subjects: ex.layout.flatMap((b) => b.subjects.map((s) => ({ name: s.sub.name, done: s.done, total: s.total }))),
      });
    }

    if (body.action === 'simulado_create') {
      const tipo = str(body.tipo, 60);
      type Pair = { materia: string; assunto: string };
      // assuntos: no simulado do conteúdo estudado, os assuntos das sessões concluídas da matéria (só eles são cobrados).
      const blocks: { name: string; minPct: number; subjects: { name: string; materia: string | null; count: number; assuntos?: Pair[] }[] }[] = [];
      let banca = str(body.banca, 80), planId: string | null = null, title = 'Simulado', level = '', carreiras: string[] = [];
      let scope: SimuladoScope = 'edital', coverage: number | null = null;
      if (body.kind === 'concurso') {
        const ex = await examLayout(str(body.planId, 40), body.size);
        if (!ex) return json(404, { error: 'Plano não encontrado.' });
        const { plan, notice } = ex;
        planId = plan.id;
        level = String(notice?.education_level ?? '');
        coverage = ex.coverage;
        scope = chooseScope(ex.coverage, body.scope);
        const studied = scope === 'estudado' ? studiedCounts(ex.layout.flatMap((b) => b.subjects.map((s) => ({ key: s.sub.id, count: s.count, total: s.total, done: s.done })))) : null;
        if (studied && !studied.size) return json(400, { error: 'Você ainda não concluiu nenhuma sessão de teoria deste concurso. Estude algumas e volte, ou faça o simulado com o edital inteiro.' });
        const deps = mapDeps(admin, quest, usage);
        carreiras = await ensureCarreiras(admin, quest, deps, plan.notice_id);
        if (!banca && notice?.board) banca = await pickBoard(String(notice.board), (q) => quest.bancas(q));
        title = (scope === 'estudado'
          ? `Simulado do conteúdo estudado (${Math.round(ex.coverage * 100)}% do edital) · ${notice?.role_name ?? ''}`
          : `Simulado ${body.size === 'reduzido' ? 'reduzido' : 'completo'} · ${notice?.role_name ?? ''}`).trim();
        // Assuntos de cada sessão concluída: os mapas já feitos (uma consulta); sessão sem mapa (concluída sem abrir as
        // questões) é mapeada agora, até MAX_NEW_SESSION_MAPS por simulado, para não demorar nem gastar demais com a IA.
        const { data: ownMaps } = studied ? await admin.from('qbank_session_maps').select('session_id, materia, assuntos, materia_of').eq('owner_id', auth.user.id).limit(5000) : { data: [] };
        const mapOf = new Map((ownMaps ?? []).map((m) => [m.session_id as string, m as { materia: string | null; assuntos: string[] | null; materia_of: Record<string, string> | null }]));
        let mapBudget = MAX_NEW_SESSION_MAPS;
        const studiedAssuntos = async (subjectName: string, materia: string | null, sessionIds: string[]): Promise<Pair[]> => {
          const unmapped = sessionIds.filter((id) => !mapOf.has(id)).slice(0, Math.max(0, mapBudget));
          mapBudget -= unmapped.length;
          await Promise.all(unmapped.map(async (sid) => {
            try {
              const m = await ensureSessionMap(admin, deps, auth.user.id, sid, materia, async () => {
                const { data: ss } = await auth.client.from('study_sessions').select('title, keyword, topic_ids').eq('id', sid).single();
                const { data: tt } = ss?.topic_ids?.length ? await auth.client.from('notice_topics').select('text').in('id', ss.topic_ids) : { data: [] };
                return { subject: subjectName, title: ss?.title ?? '', keyword: ss?.keyword ?? '', topics: (tt ?? []).map((t) => t.text), organization: String(notice?.organization ?? '') };
              });
              mapOf.set(sid, { materia: m.materia, assuntos: m.assuntos, materia_of: m.materiaOf ?? null });
            } catch (e) { console.error('mapa da sessão:', e); }
          }));
          const pairs = new Map<string, Pair>();
          for (const id of sessionIds) {
            const m = mapOf.get(id);
            for (const a of m?.assuntos ?? []) {
              const mt = m?.materia_of?.[a] ?? m?.materia;
              if (mt) pairs.set(`${mt}>${a}`, { materia: mt, assunto: a });
            }
          }
          return shuffle([...pairs.values()]);
        };
        for (const b of ex.layout) {
          const block = { name: b.name, minPct: b.minPct, subjects: [] as typeof blocks[number]['subjects'] };
          for (const { sub: s, count: full, doneIds } of b.subjects) {
            const count = studied ? studied.get(s.id) ?? 0 : full;
            if (!count) continue;
            let { data: sm } = await admin.from('qbank_subject_maps').select('materia, prompt_version').eq('subject_id', s.id).maybeSingle();
            if (!sm || (sm.prompt_version !== QMAP_PROMPT_VERSION && (!sm.materia || genericSubject(s.name)))) {
              const r = await mapSubject(deps, { name: s.name, topics: (s.notice_topics ?? []).map((t) => t.text), organization: String(notice?.organization ?? '') });
              sm = { materia: r.materia, prompt_version: QMAP_PROMPT_VERSION };
              await admin.from('qbank_subject_maps').upsert({ subject_id: s.id, owner_id: auth.user.id, materia: r.materia, banca, how: r.how, prompt_version: QMAP_PROMPT_VERSION });
            }
            block.subjects.push({ name: s.name, materia: sm.materia, count, ...(studied ? { assuntos: await studiedAssuntos(s.name, sm.materia, doneIds) } : {}) });
          }
          if (block.subjects.length) blocks.push(block);
        }
      } else {
        // Simulado personalizado entra no concurso ativo, com o desempenho dele.
        planId = await activePlan(admin, auth.user.id);
        const subjects = (Array.isArray(body.subjects) ? body.subjects : []).slice(0, 20)
          .map((s: Record<string, unknown>) => ({ name: str(s.materia, 200), materia: str(s.materia, 200) || null, assunto: str(s.assunto, 200), count: Math.max(1, Math.min(50, Number(s.count) || 5)) }))
          .filter((s: { materia: string | null }) => s.materia);
        if (!subjects.length) return json(400, { error: 'Escolha ao menos uma matéria.' });
        blocks.push({ name: 'Simulado', minPct: 0, subjects });
        title = str(body.title, 120) || `Simulado personalizado · ${subjects.map((s: { name: string }) => s.name).slice(0, 3).join(', ')}`;
      }
      const totalQ = blocks.reduce((a, b) => a + b.subjects.reduce((x, s) => x + s.count, 0), 0);
      if (totalQ > 120) return json(400, { error: 'Simulado limitado a 120 questões.' });
      // Sorteio de questões inéditas: carreira do edital (a específica e depois a geral), escolaridade e banca primeiro; completa
      // com outras bancas e, faltando, outras escolaridades. Busca vazia não gasta créditos.
      // A dificuldade fica livre, para o simulado ter a mistura de uma prova real.
      const seen = await seenQids(), chosen: { qid: string; block: string; subject: string }[] = [];
      const missing: string[] = [];
      for (const b of blocks) for (const s of b.subjects) {
        if (!s.materia) { missing.push(s.name); continue; }
        if (s.assuntos) {
          // Conteúdo estudado: matéria sem assunto mapeado fica fora (cobrar a matéria toda traria o que não foi visto).
          const got = s.assuntos.length ? await studiedQuestions(s.assuntos, s.count, seen, { banca, tipo, level, carreiras }) : [];
          for (const qid of got) chosen.push({ qid, block: b.name, subject: s.name });
          if (got.length < s.count) missing.push(`${s.name} (${got.length}/${s.count})`);
          continue;
        }
        const base: Record<string, string> = { materia: s.materia, ...(tipo ? { tipo } : {}), ...('assunto' in s && (s as { assunto?: string }).assunto ? { assunto: (s as { assunto: string }).assunto } : {}) };
        // Atualidades: só provas deste ano e do anterior, como nas sessões do cronograma.
        const minYear = recentMinYear(s.materia);
        const dated = minYear ? [minYear + 1, minYear].map((ano) => ({ ...base, ano: String(ano) })) : [base];
        const places = banca ? [...dated.map((p) => ({ ...p, banca })), ...dated] : dated;
        const steps = [...carreiras.flatMap((carreira) => places.map((p) => ({ ...p, carreira }))), ...(level ? places.map((p) => ({ ...p, nivel_escolaridade: level })) : []), ...places];
        let got: QuestQuestion[] = [];
        for (const params of steps) {
          if (got.length >= s.count) break;
          got = [...got, ...(await fetchFresh('simulado', params, s.count - got.length, new Set([...seen, ...got.map((q) => q.id)])))];
        }
        for (const q of got) { seen.add(q.id); chosen.push({ qid: q.id, block: b.name, subject: s.name }); }
        if (got.length < s.count) missing.push(`${s.name} (${got.length}/${s.count})`);
      }
      if (!chosen.length) return json(400, { error: 'Não encontramos questões para montar o simulado.' });
      const minutes = Math.max(5, Math.min(600, Number(body.minutes) || chosen.length * 3));
      const { data: sim, error } = await admin.from('simulados').insert({
        owner_id: auth.user.id, plan_id: planId, task_id: str(body.taskId, 40) || null, title: title.slice(0, 160),
        config: {
          kind: body.kind === 'concurso' ? 'concurso' : 'custom', blocks: blocks.map((b) => ({ name: b.name, minPct: b.minPct, subjects: b.subjects.map((s) => ({ name: s.name, count: s.count })) })), timed: !!body.timed, minutes, tipo, banca, missing,
          ...(body.kind === 'concurso' ? { scope, coverage } : {}),
        },
        questions: chosen,
      }).select('id').single();
      if (error || !sim) throw new Error(error?.message ?? 'Falha ao criar o simulado.');
      await log('qbank_simulado', 'ok');
      return json(200, { id: sim.id, missing });
    }

    if (body.action === 'simulado_get' || body.action === 'simulado_finish') {
      const { data: sim } = await auth.client.from('simulados').select('*').eq('id', str(body.id, 40)).maybeSingle();
      if (!sim) return json(404, { error: 'Simulado não encontrado.' });
      const qs = (sim.questions ?? []) as { qid: string; block: string; subject: string }[];
      const { data: cache } = await admin.from('qbank_questions').select('qid, payload, gabarito').in('qid', qs.map((q) => q.qid));
      const byId = new Map((cache ?? []).map((c) => [c.qid, c]));

      if (body.action === 'simulado_finish' && sim.status === 'in_progress') {
        const { data: answers } = await auth.client.from('simulado_answers').select('qid, chosen').eq('simulado_id', sim.id);
        const chosenOf = new Map((answers ?? []).map((a) => [a.qid, a.chosen as string]));
        const per = new Map<string, { total: number; correct: number }>(), perSubject = new Map<string, { total: number; correct: number }>();
        let correct = 0;
        for (const q of qs) {
          const ch = chosenOf.get(q.qid) ?? '';
          const ok = ch ? (await recordAnswer(admin, { ownerId: auth.user.id, qid: q.qid, chosen: ch, context: 'simulado', simuladoId: sim.id, planId: sim.plan_id })).correct : false;
          if (ok) correct++;
          for (const [m, k] of [[per, q.block], [perSubject, q.subject]] as const) { const e = m.get(k) ?? { total: 0, correct: 0 }; e.total++; if (ok) e.correct++; m.set(k, e); }
        }
        const cfgBlocks = ((sim.config as { blocks?: { name: string; minPct: number }[] }).blocks ?? []);
        const blocks = [...per].map(([name, e]) => {
          const minPct = cfgBlocks.find((b) => b.name === name)?.minPct ?? 0, pct = Math.round((e.correct / e.total) * 100);
          return { name, ...e, pct, minPct, passed: pct >= minPct };
        });
        const result = {
          total: qs.length, correct, answered: chosenOf.size, pct: Math.round((correct / Math.max(1, qs.length)) * 100),
          blocks, subjects: [...perSubject].map(([name, e]) => ({ name, ...e, pct: Math.round((e.correct / e.total) * 100) })),
          passed: blocks.every((b) => b.passed), seconds: Math.round((Date.now() - new Date(sim.started_at).getTime()) / 1000),
        };
        await admin.from('simulados').update({ status: 'finished', finished_at: new Date().toISOString(), result }).eq('id', sim.id);
        if (sim.task_id) await admin.from('tasks').update({ done_at: new Date().toISOString() }).eq('id', sim.task_id).eq('owner_id', auth.user.id);
        sim.status = 'finished'; sim.result = result;
      }
      const { data: answers } = await auth.client.from('simulado_answers').select('qid, chosen, struck').eq('simulado_id', sim.id);
      const finished = sim.status === 'finished';
      return json(200, {
        simulado: { id: sim.id, title: sim.title, config: sim.config, status: sim.status, started_at: sim.started_at, finished_at: sim.finished_at, result: sim.result, task_id: sim.task_id },
        questions: qs.map((q) => ({ ...q, question: byId.get(q.qid)?.payload ?? null, gabarito: finished ? byId.get(q.qid)?.gabarito ?? null : null })),
        answers: answers ?? [],
      });
    }

    return json(400, { error: 'Ação inválida.' });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await log('qbank_practice', 'error', message).catch(() => {});
    return json(502, { error: questFailure(message, 'Não foi possível concluir agora.'), detail: message.slice(0, 300) });
  }
});
