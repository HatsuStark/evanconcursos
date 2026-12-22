// Edge Function "plan-design": planejamento pedagógico com IA, em passos curtos e síncronos
// (cada chamada fica bem abaixo do limite de tempo da função):
//   {step:'laws', noticeId} → busca o texto das normas do edital fora do registro (federais no normas.leg.br, estaduais
//     no acervo ctresb/leis) → {found, missing}. Sem IA; o app chama antes da estratégia.
//   {step:'strategy', noticeId, inputs, weeks, hours} → prioridade (peso 1–5) e foco por matéria + orientações
//   {step:'sessions', noticeId, subjectId, n, minutes, level, focus, profile} → n sessões da matéria, cobrindo todos os tópicos
//   {step:'reorganize', noticeId, planNoticeId, apply?} → divide em partes as sessões que cresceram (aviso de cobertura),
//     cada parte nova no dia de um aprofundamento/consolidação da mesma matéria. Sem apply, só a prévia. Sem IA.
// O calendário é montado no app pelo scheduler determinístico e gravado por create_plan_version.
import { GeminiError, generateJson, type GeminiUsage } from '../../../shared/ai/gemini.ts';
import { aiLawRefs, findLawRefs, inRanges, type LawRef, mergeLawRefs, rangesLabel, rangesOrFilter, sessionLawRefs, storedLawRefs } from '../../../shared/legal/refs.ts';
import { LAWS, lawByKey, type LawEntry } from '../../../shared/legal/registry.ts';
import { contentNeed, DEEP_PREFIX, lawSessionParts, PRACTICE_PREFIX, type LawSize, mergeShortLawSessions, PLAN_PROMPT_VERSION, PlanInputs, PlanStrategy, repairSessions, sessionsJsonSchema, sessionsPrompt, strategyJsonSchema, strategyPrompt, SubjectSessions } from '../../../shared/ai/plan.ts';
import { alignRefsToSubject } from '../../../shared/ai/plan-align.ts';
import { articleGaps, editalArticleGuide, fillArticleGaps, lawCite, requiredLaws, strictLaws, trimToEdital, type LawArticle, type RequiredLaw } from '../../../shared/ai/plan-coverage.ts';
import { isOpenEnded } from '../../../shared/domain/rounds.ts';
import { aiFor, defaultModel, keyFor } from '../_shared/ai.ts';
import { adminClient, CORS, json, logUsage, requireUser } from '../_shared/http.ts';
import { ensureLaw, ownLaws } from '../_shared/legal.ts';
import { resolveCitedNorms } from '../_shared/resolve-laws.ts';
import { localKey, localNormsCited, ufOf } from '../../../shared/legal/resolve.ts';

// Teto de sessões por matéria no plano sem prazo (conteúdo medido): um código inteiro dividido em partes cabe.
const MAX_GROW = 400;
const int = (v: unknown, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number(v) || 0)));

// Tamanho do texto vigente dos artigos da sessão (texto oficial no banco). Sem artigo, ou lei fora do banco, null: a
// sessão fica como a IA montou.
async function lawSize(admin: ReturnType<typeof adminClient>, refs: LawRef[], own: LawEntry[]): Promise<LawSize[] | null> {
  const out: LawSize[] = [];
  for (const ref of refs.slice(0, 4)) {
    const law = lawByKey(ref.law, own);
    if (!law) return null;
    // Lei do registro ainda fora do banco é baixada agora (uma vez para todos), para a sessão poder ser medida.
    const normId = await ensureLaw(admin, law);
    if (!normId) return null;
    const { data: arts } = await admin.from('legal_articles').select('label, num, suffix, text, revoked, ord').eq('norm_id', normId)
      .or(rangesOrFilter(ref.ranges)).order('ord').limit(400);
    const hit = (arts ?? []).filter((a) => inRanges(ref.ranges, a.num, a.suffix));
    if (!hit.length) return null;
    const live = hit.filter((a) => !a.revoked);
    out.push({
      law: ref.law, short: law.short, ranges: rangesLabel(ref), liveChars: live.reduce((n, a) => n + a.text.length, 0), liveArticles: live.length, revokedArticles: hit.length - live.length,
      // No título, a lei precisa ser achada de novo: a sigla, se o registro a reconhece; senão o nome.
      cite: new RegExp(law.match.source, 'i').test(law.short) ? law.short : law.name,
      articles: hit.map((a) => ({ label: a.label, num: a.num, suffix: a.suffix, chars: a.text.length, revoked: a.revoked })),
    });
  }
  return out.length ? out : null;
}

// Artigos que o edital pede (texto oficial no banco), para conferir a cobertura das sessões. Lei inteira longa (um
// código citado sem artigos) fica de fora: aí a escolha dos assuntos é da IA.
async function requiredArticles(admin: ReturnType<typeof adminClient>, reqs: RequiredLaw[], own: LawEntry[]) {
  const out: (RequiredLaw & { articles: LawArticle[] })[] = [];
  for (const req of reqs.slice(0, 12)) {
    const law = lawByKey(req.law, own);
    const normId = law ? await ensureLaw(admin, law) : null;
    if (!normId) continue;
    let q = admin.from('legal_articles').select('num, suffix, revoked, heading').eq('norm_id', normId);
    if (req.ranges.length) q = q.or(rangesOrFilter(req.ranges));
    const { data } = await q.order('ord').limit(1000);
    const articles = ((data ?? []) as LawArticle[]).filter((a) => inRanges(req.ranges, a.num, a.suffix));
    if (!req.ranges.length && articles.length > 400) continue;
    out.push({ ...req, articles });
  }
  return out;
}

// Artigos com o cabeçalho (título, capítulo, seção) de cada lei citada nas sessões, para conferir se o nome da sessão
// bate com o assunto dos artigos. Lei não guardada fica de fora (a conferência a pula).
async function lawHeadings(admin: ReturnType<typeof adminClient>, keys: string[], own: LawEntry[]) {
  const out = new Map<string, LawArticle[]>();
  for (const key of keys.slice(0, 12)) {
    const law = lawByKey(key, own);
    const normId = law ? await ensureLaw(admin, law) : null;
    if (!normId) continue;
    const list: LawArticle[] = [];
    for (let from = 0; from < 6000; from += 1000) {
      const { data } = await admin.from('legal_articles').select('num, suffix, revoked, heading').eq('norm_id', normId).order('ord').range(from, from + 999);
      list.push(...((data ?? []) as LawArticle[]));
      if ((data ?? []).length < 1000) break;
    }
    out.set(key, list);
  }
  return out;
}

// Artigos da sessão: os que a IA listou no campo laws, mais os que o próprio título cita com número (a lista às vezes
// esquece um). Sem lista da IA, a leitura do título (e do item do edital) de antes. Lista que não acha nenhum artigo no
// banco (número trocado) cede lugar à do título, se esta achar.
async function sessionRefs(admin: ReturnType<typeof adminClient>, x: SubjectSessions['sessions'][number], topics: string[], subject: string, own: LawEntry[]) {
  const fromTitle = sessionLawRefs(x.title, x.topics.map((t) => topics[t - 1] ?? ''), subject, own);
  const ai = aiLawRefs(x.laws, own);
  if (!ai.length) return { refs: fromTitle, size: await lawSize(admin, fromTitle, own) };
  const refs = mergeLawRefs(ai, findLawRefs(x.title, subject, own).filter((r) => r.ranges.length));
  const size = await lawSize(admin, refs, own);
  if (size || !fromTitle.length) return { refs, size };
  const t = await lawSize(admin, fromTitle, own);
  return t ? { refs: fromTitle, size: t } : { refs, size };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Método não permitido.' });
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  const body = await req.json().catch(() => ({}));
  const { model, apiKey } = aiFor('plan');
  const admin = adminClient();
  const operation = body.step === 'strategy' ? 'plan_strategy' : 'plan_sessions';
  let usage: GeminiUsage | null = null, latencyMs: number | null = null;
  try {
    // Edital e matérias lidos como o usuário: a RLS garante que são dele.
    const { data: notice } = await auth.client.from('notices').select('id, organization, role_name, role_duties, structure, board, exam_date, notes, status').eq('id', String(body.noticeId ?? '')).maybeSingle();
    if (!notice || notice.status !== 'reviewed') return json(404, { error: 'Edital não encontrado ou ainda não conferido.' });

    if (body.step === 'laws') {
      const { data: subs } = await auth.client.from('notice_subjects').select('notice_topics(text)').eq('notice_id', notice.id);
      const texts = (subs ?? []).flatMap((s) => (s.notice_topics as { text: string }[]).map((t) => t.text));
      const org = notice.organization ?? '';
      const r = await resolveCitedNorms(admin, texts, { org, uf: ufOf(org), known: await ownLaws(admin, auth.user.id, { uploads: false }), deadline: Date.now() + 100_000 });
      return json(200, r);
    }

    if (body.step === 'strategy') {
      const inputs = PlanInputs.safeParse(body.inputs);
      if (!inputs.success) return json(400, { error: 'Respostas do questionário inválidas.' });
      const { data: subs } = await auth.client.from('notice_subjects').select('id, name, is_core, questions, weight, notice_topics(text)').eq('notice_id', notice.id).order('position');
      if (!subs?.length) return json(400, { error: 'Edital sem matérias.' });
      const refs = subs.map((s, i) => {
        const topics = (s.notice_topics ?? []) as { text: string }[];
        return {
          ref: `S${i + 1}`, id: s.id as string, name: s.name as string, core: s.is_core as boolean, questions: s.questions as number, weight: s.weight as number,
          level: inputs.data.levels[s.id as string] ?? 1, topics: topics.length, chars: topics.reduce((a, t) => a + t.text.length, 0),
        };
      });
      const r = await generateJson({
        apiKey, model, schema: PlanStrategy, jsonSchema: strategyJsonSchema(),
        parts: [{ text: strategyPrompt({ role: notice.role_name, board: notice.board, examDate: isOpenEnded(notice.exam_date, new Date().toISOString().slice(0, 10)) ? '' : notice.exam_date ?? '', weeks: int(body.weeks, 1, 260), hours: int(body.hours, 1, 20000), profile: inputs.data.profile, notes: notice.notes ?? [], subjects: refs, duties: notice.role_duties ?? '', otherRoles: notice.structure?.otherRoles ?? [] }) }],
      });
      usage = r.usage; latencyMs = r.latencyMs;
      await logUsage(admin, { ownerId: auth.user.id, operation, model, promptVersion: PLAN_PROMPT_VERSION, usage, latencyMs, status: 'ok' });
      // Códigos S1..Sn de volta para ids; matéria sem resposta mantém o peso do edital.
      const subjects = refs.map((s) => {
        const a = r.data.subjects.find((x) => x.ref.trim().toUpperCase() === s.ref);
        return { subjectId: s.id, weight: a?.weight ?? s.weight, focus: a?.focus ?? '' };
      });
      return json(200, { strategy: { advice: r.data.advice.filter(Boolean).slice(0, 6), subjects }, model, promptVersion: PLAN_PROMPT_VERSION });
    }

    if (body.step === 'sessions') {
      const n = int(body.n, 1, 400);
      const { data: subject } = await auth.client.from('notice_subjects').select('id, name, questions, notice_id, notice_topics(text, position)')
        .eq('id', String(body.subjectId ?? '')).eq('notice_id', notice.id).maybeSingle();
      if (!subject) return json(404, { error: 'Matéria não encontrada.' });
      const topics = ((subject.notice_topics ?? []) as { text: string; position: number }[]).sort((a, b) => a.position - b.position).map((t) => t.text);
      // Conteúdo apertado (compact): a IA divide pelo conteúdo, sem o limite de n (que a fazia juntar temas a esmo), e o
      // repairSessions junta depois as pouco cobradas em visão geral, guardando as muito cobradas.
      const asked = body.compact === true ? Math.max(n, Math.min(MAX_GROW, Math.max(40, topics.length * 2))) : n;
      // Leis que a IA pode citar no campo laws: as do registro, as achadas nos editais e as que o estudante enviou em PDF.
      // Norma da matéria que o passo "laws" não alcançou (prazo, rede) ganha mais uma tentativa curta aqui.
      const org = notice.organization ?? '';
      await resolveCitedNorms(admin, topics, { org, uf: ufOf(org), known: await ownLaws(admin, auth.user.id, { uploads: false }), deadline: Date.now() + 12_000 }).catch(() => null);
      const own = await ownLaws(admin, auth.user.id);
      // "Constituição Estadual" e "Lei Orgânica Municipal", sem nome, são as do órgão do edital.
      const local = new Set(localNormsCited(topics.join('\n'), org).filter((l) => l.generic).map(localKey));
      // Artigos que o edital pede, com o assunto oficial de cada um: vão no prompt (a IA nomeava a sessão pelo número) e
      // conferem a resposta (artigo fora do edital sai; o que faltou entra).
      const required = await requiredArticles(admin, requiredLaws(topics, subject.name, own), own);
      const cite = (k: string) => lawCite(k, own);
      const ask = (m: string) => generateJson({
        apiKey: keyFor(m), model: m, schema: SubjectSessions, jsonSchema: sessionsJsonSchema(), temperature: 0.3,
        parts: [{ text: sessionsPrompt({
          role: notice.role_name, board: notice.board, profile: String(body.profile ?? '').slice(0, 1500), subject: subject.name,
          level: int(body.level, 0, 3), questions: subject.questions, focus: String(body.focus ?? '').slice(0, 300), n: asked,
          minutesPerSession: int(body.minutes, 15, 960), topics, duties: notice.role_duties ?? '', otherRoles: notice.structure?.otherRoles ?? [],
          // Das normas achadas em editais (de todos), só as citadas nesta matéria; as enviadas pelo estudante, todas.
          laws: [...LAWS, ...own.filter((l) => l.urn.startsWith('upload:') || local.has(l.key) || new RegExp(l.match.source, 'i').test(topics.join('\n')))].map((l) => ({ key: l.key, name: l.name })),
          articleGuide: editalArticleGuide(required, cite),
        }) }],
      });
      // Resposta sem sessões (o Haiku deixou vazia uma matéria sem tópicos na avaliação): o modelo padrão tenta de novo,
      // antes de o repairSessions montar sessões genéricas ("Estudo 1 de N").
      let used = model, r = await ask(model);
      if (!r.data.sessions.length && model !== defaultModel()) {
        await logUsage(admin, { ownerId: auth.user.id, operation, model, promptVersion: PLAN_PROMPT_VERSION, usage: r.usage, latencyMs: r.latencyMs, status: 'ok', error: `sem sessões: refeito com ${defaultModel()}` });
        used = defaultModel();
        r = await ask(used);
      }
      usage = r.usage; latencyMs = r.latencyMs;
      // Sessão de lei quase vazia (artigos revogados ou só remissivos) é juntada à vizinha da mesma lei; repairSessions
      // divide a maior para manter as n sessões.
      let sized = await Promise.all(r.data.sessions.map((x) => sessionRefs(admin, x, topics, subject.name, own)));
      // Nome e artigos que não batem (a IA cita os números de memória): na lei que o edital enumera, a sessão ganha o nome
      // oficial dos artigos; nas demais, a faixa vai para o capítulo que tem o nome da sessão.
      const strict = strictLaws(topics, subject.name, own);
      const headings = await lawHeadings(admin, [...new Set(sized.flatMap((z) => z.refs.map((x) => x.law)))], own);
      const aligned = alignRefsToSubject(r.data.sessions.map((x, i) => ({ ...x, refs: sized[i]!.refs })), (k) => headings.get(k), cite, strict);
      for (const i of new Set(aligned.fixes.filter((f) => f.kind === 'move').map((f) => f.index))) {
        sized[i] = { refs: aligned.sessions[i]!.refs ?? [], size: await lawSize(admin, aligned.sessions[i]!.refs ?? [], own) };
      }
      // Artigos que o edital não cita, nas leis que ele só cita por artigo, saem; sessão que fica sem nada sai junto.
      const trimmed = trimToEdital(aligned.sessions, required, strict, cite);
      for (const i of new Set(trimmed.fixes.map((f) => f.index))) {
        if (!trimmed.removed.includes(i)) sized[i] = { refs: trimmed.sessions[i]!.refs ?? [], size: await lawSize(admin, trimmed.sessions[i]!.refs ?? [], own) };
      }
      const keep = (_: unknown, i: number) => !trimmed.removed.includes(i);
      const base = trimmed.sessions.filter(keep);
      sized = sized.filter(keep);
      // Artigos do edital que nenhuma sessão pegou (lei citada inteira, buraco entre faixas) vão para a sessão mais
      // próxima da mesma lei, que é medida de novo: se crescer além de um dia, a divisão em partes abaixo cuida.
      const gaps = articleGaps(required, sized);
      const filled = fillArticleGaps(base.map((x, i) => ({ ...x, refs: sized[i]!.refs })), gaps, cite, { topicBase: 1 });
      for (const i of new Set(filled.fixes.map((f) => f.index))) sized[i] = { refs: filled.sessions[i]!.refs, size: await lawSize(admin, filled.sessions[i]!.refs, own) };
      const short = mergeShortLawSessions(filled.sessions.map(({ refs, ...x }) => ({ ...x, ...(refs.length ? { refs } : {}) })), sized.map((z) => z.size));
      const minutes = int(body.minutes, 15, 960);
      // Plano sem prazo (grow): tantas sessões quanto o conteúdo pede (lei longa em partes), nunca menos que n; o app
      // estende o calendário até caber. Com prazo, exatamente n.
      const need = body.grow === true ? contentNeed(short.sessions.map((x) => ({ ...x, ...(x.days ? { effort: x.days } : {}) })), short.sizes, minutes) : 0;
      const target = Math.min(MAX_GROW, Math.max(n, need));
      const { sessions, fixes } = repairSessions({ ...r.data, sessions: short.sessions }, target, topics, { sizes: short.sizes, minutes });
      if (target > n) fixes.unshift(`sem prazo: ${target} sessões para o conteúdo (pedidas ${n})`);
      if (asked > n) fixes.unshift(`conteúdo apertado: IA dividiu em ${short.sessions.length}, juntadas em ${n}`);
      fixes.unshift(...short.merged.map((m) => `lei curta: ${m}`));
      fixes.unshift(...filled.fixes.map((f) => `artigos do edital: ${lawCite(f.law, own)}, ${rangesLabel(f)} em "${f.before}"`));
      fixes.unshift(...trimmed.fixes.map((f) => (f.after ? `fora do edital: "${f.before}" virou "${f.after}"` : `fora do edital: "${f.before}" removida`)));
      fixes.unshift(...aligned.fixes.map((f) => `assunto dos artigos: "${f.before}" virou "${f.after}"`));
      await logUsage(admin, { ownerId: auth.user.id, operation, model: used, promptVersion: PLAN_PROMPT_VERSION, usage, latencyMs, status: 'ok' });
      return json(200, { sessions, fixes });
    }

    if (body.step === 'reorganize') {
      type Task = { id: string; date: string; position: number; minutes: number; kind: string; subject_id: string | null; session_id: string | null; title: string; done_at: string | null };
      const { data: pn } = await auth.client.from('plan_notices').select('id, plan_id, items, seen_at').eq('id', String(body.planNoticeId ?? '')).maybeSingle();
      const { data: plan } = pn ? await auth.client.from('study_plans').select('id, notice_id').eq('id', pn.plan_id).maybeSingle() : { data: null };
      if (!pn || pn.seen_at || !plan || plan.notice_id !== notice.id) return json(404, { error: 'Aviso não encontrado ou já resolvido.' });
      const own = await ownLaws(admin, auth.user.id);
      const { data: rows } = await auth.client.from('tasks').select('id, date, position, minutes, kind, subject_id, session_id, title, done_at')
        .eq('plan_id', plan.id).is('superseded_in_version', null).order('date').order('position');
      const tasks = (rows ?? []) as Task[];
      const isDeep = (t: Task) => t.kind === 'theory' && (t.title.startsWith(DEEP_PREFIX) || t.title.startsWith(PRACTICE_PREFIX));
      const used = new Set<string>();
      const parts: { sessionId: string; title: string; lawRefs: LawRef[]; extra: { title: string; lawRefs: LawRef[]; replaceTaskId: string }[] }[] = [];
      const preview: { subject: string; session: string; date: string; parts: { title: string; date: string; replaces: string | null }[]; missingDays: number }[] = [];
      const items = (pn.items ?? []) as { subject: string; sessionId?: string }[];
      for (const sid of [...new Set(items.map((i) => i.sessionId).filter((x): x is string => !!x))]) {
        const { data: s } = await auth.client.from('study_sessions').select('id, subject_id, title, keyword, incidence, law_refs').eq('id', sid).maybeSingle();
        const theory = tasks.find((t) => t.session_id === sid && t.kind === 'theory');
        const refs = s ? storedLawRefs(s.law_refs) : null;
        if (!s || !theory || theory.done_at || !refs) continue;
        const size = await lawSize(admin, refs, own);
        if (!size) continue;
        // Dias livres da mesma matéria depois da sessão: aprofundamentos e revisões com questões primeiro, depois consolidação.
        const later = tasks.filter((t) => t.subject_id === s.subject_id && !t.done_at && !used.has(t.id) && t.date > theory.date);
        const pool = [...later.filter(isDeep), ...later.filter((t) => t.kind === 'consolidation')];
        const x = { title: s.title, keyword: s.keyword, topics: [] as number[], incidence: s.incidence, refs }, minutes = theory.minutes || 60;
        const want = lawSessionParts(x, size, minutes, 4);
        const k = Math.min(want.length, 1 + pool.length);
        const split = k === want.length ? want : lawSessionParts(x, size, minutes, k);
        const chosen = pool.slice(0, split.length - 1).sort((a, b) => a.date.localeCompare(b.date) || a.position - b.position);
        chosen.forEach((t) => used.add(t.id));
        const subject = items.find((i) => i.sessionId === sid)?.subject ?? '';
        preview.push({ subject, session: s.title, date: theory.date, missingDays: want.length - split.length,
          parts: split.length > 1 ? split.map((p, j) => ({ title: p.title, date: j ? chosen[j - 1]!.date : theory.date, replaces: j ? chosen[j - 1]!.title : null })) : [] });
        if (split.length > 1) parts.push({ sessionId: s.id, title: split[0]!.title, lawRefs: split[0]!.refs ?? refs, extra: split.slice(1).map((p, j) => ({ title: p.title, lawRefs: p.refs ?? [], replaceTaskId: chosen[j]!.id })) });
      }
      if (body.apply !== true) return json(200, { preview });
      const { error } = await auth.client.rpc('split_plan_sessions', { p_plan: plan.id, p_data: { notice: pn.id, parts, summary: { kind: 'split', at: new Date().toISOString().slice(0, 10), sessions: parts.length } } });
      if (error) return json(400, { error: error.message });
      return json(200, { changed: parts.length });
    }

    return json(400, { error: 'Passo inválido.' });
  } catch (err) {
    if (err instanceof GeminiError) usage = err.usage;
    const message = err instanceof Error ? err.message : String(err);
    await logUsage(admin, { ownerId: auth.user.id, operation, model, promptVersion: PLAN_PROMPT_VERSION, usage, latencyMs, status: 'error', error: message });
    const status = err instanceof GeminiError && err.status === 429 ? 429 : 502;
    return json(status, { error: status === 429 ? 'Limite de uso da IA atingido; tentando de novo.' : 'A IA não respondeu como esperado.', detail: message.slice(0, 300) });
  }
});
