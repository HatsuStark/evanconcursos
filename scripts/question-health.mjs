// Diagnóstico das questões do cronograma nos dados reais (só leitura): quem ficou sem questão e quem vai ficar.
// Uso: node scripts/question-health.mjs [dias]   (padrão: 3 dias para trás)
// 1) Listas vazias registradas pela função questions (ai_usage.error = "vazio:motivo tipo tarefa"), por tarefa, dizendo se
//    a tarefa recebeu questão depois (no modo misturado, um tema esgotado é seguido de outro: isso não é falha).
// 2) Risco nas tarefas de hoje e amanhã: reforço sem tema concluído na matéria (cai na busca por assuntos fracos, sem a IA)
//    e revisão semanal sem nenhum tema concluído.
import { readFileSync } from 'node:fs';
import pg from 'pg';

const root = new URL('..', import.meta.url);
const env = Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const url = new URL(readFileSync(new URL('supabase/.temp/pooler-url', root), 'utf8').trim()); url.password = encodeURIComponent(env.SUPABASE_DB_PASSWORD);
const db = new pg.Client({ connectionString: url.href, ssl: { rejectUnauthorized: false } }); await db.connect();
const days = Math.max(1, Number(process.argv[2]) || 3);
let problems = 0;

try {
  const { rows: misses } = await db.query(`
    with m as (
      select owner_id, created_at, split_part(error, ' ', 1) as reason, split_part(error, ' ', 2) as kind, nullif(split_part(error, ' ', 3), '') as task_id
      from public.ai_usage where operation = 'qbank_fetch' and error like 'vazio:%' and created_at > now() - make_interval(days => $1))
    select u.email, m.kind, m.task_id, t.title, t.date, count(*) as vezes, max(m.created_at) as ultima, string_agg(distinct m.reason, ', ') as motivos,
      (select count(*) from public.question_attempts a where a.task_id::text = m.task_id) as respondidas,
      exists (select 1 from public.ai_usage x where x.owner_id = m.owner_id and x.operation = 'qbank_fetch' and x.error is null and x.created_at > max(m.created_at)
        and x.created_at < max(m.created_at) + interval '2 minutes') as seguiu_ok
    from m join auth.users u on u.id = m.owner_id left join public.tasks t on t.id::text = m.task_id
    group by u.email, m.kind, m.task_id, t.title, t.date, m.owner_id order by ultima desc`, [days]);
  console.log(`\n1) Listas vazias nos últimos ${days} dias: ${misses.length} tarefa(s)`);
  for (const r of misses) {
    // Misturado (semanal/reforço) com busca boa logo depois: o app trocou de tema, não faltou questão.
    const benign = r.seguiu_ok && ['weekly_review', 'consolidation', 'final_review'].includes(r.kind);
    if (!benign) problems++;
    console.log(`   ${benign ? 'ok   ' : 'FALHA'} ${r.email} · ${r.kind} · ${r.title ?? r.task_id ?? 'fora do cronograma'} (${r.date ? new Date(r.date).toISOString().slice(0, 10) : '—'}) · ${r.vezes}x ${r.motivos} · respondidas ${r.respondidas}`);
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
          where d.plan_id = t.plan_id and d.kind = 'theory' and d.done_at is not null and s.subject_id = t.subject_id))
        or (t.kind = 'weekly_review' and not exists (
          select 1 from public.tasks d where d.plan_id = t.plan_id and d.kind = 'theory' and d.done_at is not null and d.session_id is not null))
      )
    order by u.email, t.date`);
  console.log(`\n2) Tarefas de hoje e amanhã em risco (alunos ativos nos últimos 14 dias): ${risky.length}`);
  for (const r of risky) console.log(`   RISCO ${r.email} · ${new Date(r.date).toISOString().slice(0, 10)} · ${r.kind} · ${r.materia ?? ''} · ${r.title}`);
  console.log(problems ? `\n${problems} falha(s) de lista vazia.` : '\nNenhuma falha de lista vazia.');
  if (problems) process.exitCode = 1;
} finally {
  await db.end();
}
