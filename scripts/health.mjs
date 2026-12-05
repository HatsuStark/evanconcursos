// Diagnóstico do app nos dados reais (só leitura): falhas que o aluno vê como tela vazia ou espera sem fim, mesmo quando
// nenhuma função dá erro. Uso: node scripts/health.mjs [dias]   (padrão: 3 dias para trás). Sai com código 1 se houver FALHA.
// 1) Listas de questões vazias registradas pela função questions (ai_usage.error = "vazio:motivo tipo tarefa").
// 2) Tarefas de hoje e amanhã em risco: reforço/revisão final sem tema na matéria, revisão semanal sem tema concluído.
// 3) Erros de IA e de APIs externas (ai_usage), por operação e mensagem.
// 4) Trabalhos presos: ai_jobs "running" e revisões em áudio sem ficar prontas.
// 5) Consistência do cronograma: sessão inexistente, matéria trocada, tarefa repetida, plano ativo sem tarefa.
// 6) Apostilas sem a conferência da IA, ou com erro apontado que não deu para corrigir sozinho.
import { readFileSync } from 'node:fs';
import pg from 'pg';

const root = new URL('..', import.meta.url);
const env = Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const url = new URL(readFileSync(new URL('supabase/.temp/pooler-url', root), 'utf8').trim()); url.password = encodeURIComponent(env.SUPABASE_DB_PASSWORD);
const db = new pg.Client({ connectionString: url.href, ssl: { rejectUnauthorized: false } }); await db.connect();
const days = Math.max(1, Number(process.argv[2]) || 3);
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '—');
let failures = 0;
const fail = (line) => { failures++; console.log(`   FALHA ${line}`); };
const warn = (line) => console.log(`   aviso ${line}`);

try {
  // 1) Misturado (semanal/reforço) com busca boa logo depois: o app trocou de tema, não faltou questão.
  const { rows: misses } = await db.query(`
    with m as (
      select owner_id, created_at, split_part(error, ' ', 1) as reason, split_part(error, ' ', 2) as kind, nullif(split_part(error, ' ', 3), '') as task_id
      from public.ai_usage where operation = 'qbank_fetch' and error like 'vazio:%' and created_at > now() - make_interval(days => $1))
    select u.email, m.kind, m.task_id, t.title, t.date, count(*) as vezes, string_agg(distinct m.reason, ', ') as motivos,
      (select count(*) from public.question_attempts a where a.task_id::text = m.task_id) as respondidas,
      exists (select 1 from public.ai_usage x where x.owner_id = m.owner_id and x.operation = 'qbank_fetch' and x.error is null and x.created_at > max(m.created_at)
        and x.created_at < max(m.created_at) + interval '2 minutes') as seguiu_ok
    from m join auth.users u on u.id = m.owner_id left join public.tasks t on t.id::text = m.task_id
    group by u.email, m.kind, m.task_id, t.title, t.date, m.owner_id order by max(m.created_at) desc`, [days]);
  console.log(`\n1) Listas de questões vazias (${days} dias): ${misses.length} tarefa(s)`);
  for (const r of misses) {
    const line = `${r.email} · ${r.kind} · ${r.title ?? r.task_id ?? 'fora do cronograma'} (${day(r.date)}) · ${r.vezes}x ${r.motivos} · respondidas ${r.respondidas}`;
    if (r.seguiu_ok && ['weekly_review', 'consolidation', 'final_review'].includes(r.kind)) console.log(`   ok    ${line} (outro tema em seguida)`);
    else fail(line);
  }

  const { rows: risky } = await db.query(`
    select u.email, t.kind, t.date, t.title, ns.name as materia
    from public.tasks t join public.study_plans p on p.id = t.plan_id join auth.users u on u.id = t.owner_id
    left join public.notice_subjects ns on ns.id = t.subject_id
    where t.superseded_in_version is null and t.done_at is null and t.goal_questions > 0 and t.date between current_date and current_date + 1
      and p.status = 'active' and u.last_sign_in_at > now() - interval '14 days'
      and (
        (t.kind in ('consolidation', 'final_review') and t.session_id is null and t.subject_id is not null and not exists (
          select 1 from public.tasks d join public.study_sessions s on s.id = d.session_id
          where d.plan_id = t.plan_id and d.kind = 'theory' and d.superseded_in_version is null and s.subject_id = t.subject_id))
        or (t.kind = 'weekly_review' and not exists (
          select 1 from public.tasks d where d.plan_id = t.plan_id and d.kind = 'theory' and d.done_at is not null and d.session_id is not null))
      )
    order by u.email, t.date`);
  console.log(`\n2) Tarefas de hoje e amanhã sem de onde tirar questões (alunos ativos em 14 dias): ${risky.length}`);
  for (const r of risky) warn(`${r.email} · ${day(r.date)} · ${r.kind} · ${r.materia ?? ''} · ${r.title}`);

  // 3) Mesma falha repetida para o mesmo aluno, ou chave/credencial recusada, é FALHA; o resto é aviso.
  const { rows: errors } = await db.query(`
    select operation, left(regexp_replace(coalesce(error, ''), '[0-9a-f-]{36}', '<id>', 'g'), 140) as erro, count(*) as n,
      count(distinct owner_id) as alunos, max(created_at) as ultima, max(per_user) as pior
    from (select *, count(*) over (partition by owner_id, operation, left(error, 60)) as per_user from public.ai_usage
          where status = 'error' and created_at > now() - make_interval(days => $1)) e
    group by 1, 2 order by n desc`, [days]);
  console.log(`\n3) Erros de IA e APIs (${days} dias): ${errors.length} tipo(s)`);
  for (const r of errors) {
    const line = `${r.operation} · ${r.n}x, ${r.alunos} aluno(s), última ${day(r.ultima)} · ${r.erro}`;
    if (/\b40[13]\b|inv[áa]lida|quota|billing|cr[ée]dito/i.test(r.erro) || r.pior >= 3) fail(line); else warn(line);
  }

  const { rows: stuck } = await db.query(`
    select 'ai_jobs:' || kind as what, count(*) as n, min(started_at) as desde from public.ai_jobs
      where status = 'running' and started_at < now() - interval '10 minutes' and started_at > now() - make_interval(days => $1) group by kind
    union all
    select 'audio_reviews:' || status, count(*), min(updated_at) from public.audio_reviews
      where status not in ('ready', 'failed') and updated_at < now() - interval '30 minutes' and updated_at > now() - make_interval(days => $1) group by status`, [days]);
  console.log(`\n4) Trabalhos presos (${days} dias): ${stuck.length} tipo(s)`);
  for (const r of stuck) warn(`${r.what} · ${r.n} desde ${day(r.desde)} (a função descarta job parado; conferir se o aluno ficou esperando)`);

  const { rows: checks } = await db.query(`
    with live as (select * from public.tasks where superseded_in_version is null and date >= current_date)
    select 'tarefa com sessão inexistente' as chk, count(*) as n from live t where t.session_id is not null and not exists (select 1 from public.study_sessions s where s.id = t.session_id)
    union all select 'tarefa de estudo sem matéria', count(*) from live t where t.kind in ('theory', 'consolidation', 'final_review', 'lei_seca', 'pente_fino') and t.subject_id is null
    union all select 'teoria/lei seca sem sessão', count(*) from live t where t.kind in ('theory', 'lei_seca') and t.session_id is null
    union all select 'matéria de outro edital', count(*) from live t join public.study_plans p on p.id = t.plan_id join public.notice_subjects ns on ns.id = t.subject_id where ns.notice_id <> p.notice_id
    union all select 'sessão de outra matéria', count(*) from live t join public.study_sessions s on s.id = t.session_id where s.subject_id <> t.subject_id
    union all select 'mesma sessão duas vezes no dia', count(*) from (select 1 from live where session_id is not null and kind = 'theory' group by plan_id, date, session_id having count(*) > 1) x
    union all select 'teoria sem meta de questões', count(*) from live t where t.kind = 'theory' and coalesce(t.goal_questions, 0) = 0
    union all select 'plano ativo sem tarefa em 7 dias (já começado)', count(*) from public.study_plans p join public.plan_versions v on v.id = p.active_version_id
      where p.status = 'active' and coalesce((v.inputs->>'startDate')::date, current_date) <= current_date
        and exists (select 1 from public.tasks t where t.plan_id = p.id and t.superseded_in_version is null and t.date > current_date + 6)
        and not exists (select 1 from public.tasks t where t.plan_id = p.id and t.superseded_in_version is null and t.date between current_date and current_date + 6)`);
  console.log('\n5) Consistência do cronograma (tarefas de hoje em diante)');
  for (const r of checks) if (Number(r.n)) fail(`${r.chk}: ${r.n}`); else console.log(`   ok    ${r.chk}`);

  // 6) Apostilas novas passam pela conferência da IA (guide-check.ts) logo depois de escritas: sem ela, a conferência
  // não coube no prazo ou falhou (ver guide_check na seção 3). Parágrafo com erro sem correção aplicável fica para revisar.
  const { rows: [chk] } = await db.query(`
    select count(*) filter (where content->'conferencia' is null) as sem,
      count(*) filter (where jsonb_array_length(coalesce(content->'conferencia'->'nao_corrigidos', '[]')) > 0) as pendentes, count(*) as total
    from public.study_guides where created_at > now() - make_interval(days => $1) and coalesce(content->>'parcial', 'false') <> 'true'`, [days]);
  console.log(`\n6) Conferência das apostilas (${days} dias): ${chk.total} apostila(s), ${chk.sem} sem conferência, ${chk.pendentes} com parágrafo a revisar`);
  if (Number(chk.sem)) warn(`${chk.sem} sem conferência: rode node --experimental-strip-types scripts/check-guides.ts --apply`);
  if (Number(chk.pendentes)) warn(`${chk.pendentes} com erro apontado sem correção aplicável (content.conferencia.nao_corrigidos)`);

  console.log(failures ? `\n${failures} FALHA(S).` : '\nNenhuma falha.');
  if (failures) process.exitCode = 1;
} finally {
  await db.end();
}
