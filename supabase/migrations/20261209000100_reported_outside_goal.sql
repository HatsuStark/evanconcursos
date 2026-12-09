-- Questão com erro relatado pelo estudante sai da meta de questões: a resposta (se houver) não conta para a meta da
-- tarefa, nem para as questões do dia e da semana. O estudante não lê public.feedback; esta função devolve só os qids
-- que ele mesmo relatou. A mesma regra está na tela (useReportedQids, web/src/lib/feedback.ts).
create or replace function public.my_reported_qids()
returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct f.qid), '{}') from public.feedback f
  where f.owner_id = auth.uid() and f.kind = 'questao' and f.qid is not null;
$$;
revoke all on function public.my_reported_qids() from public, anon;
grant execute on function public.my_reported_qids() to authenticated;

create or replace function public.study_activity(p_plan uuid, p_from date)
returns table (day date, seconds int, questions int, tasks_done int, discursives int)
language sql stable security invoker set search_path = '' as $$
  with rep as (select public.my_reported_qids() as qids)
  select a.d, sum(a.s)::int, sum(a.q)::int, sum(a.t)::int, sum(a.r)::int
  from (
    select sd.day as d, sd.seconds as s, 0 as q, 0 as t, 0 as r from public.study_days sd where sd.plan_id = p_plan and sd.day >= p_from
    union all
    select (qa.created_at at time zone 'America/Sao_Paulo')::date, 0, 1, 0, 0 from public.question_attempts qa
    left join public.tasks tk on tk.id = qa.task_id
    cross join rep
    where qa.plan_id = p_plan and qa.created_at >= (p_from::timestamp at time zone 'America/Sao_Paulo')
      and not (tk.session_id is not null and qa.session_id is not null and qa.session_id <> tk.session_id)
      and not (qa.qid = any (rep.qids))
    union all
    select (t.done_at at time zone 'America/Sao_Paulo')::date, 0, 0, 1, 0 from public.tasks t
    where t.plan_id = p_plan and t.done_at >= (p_from::timestamp at time zone 'America/Sao_Paulo')
    union all
    select (da.graded_at at time zone 'America/Sao_Paulo')::date, 0, 0, 0, 1 from public.discursive_answers da
    where da.notice_id = (select notice_id from public.study_plans where id = p_plan)
      and da.graded_at >= (p_from::timestamp at time zone 'America/Sao_Paulo')
  ) a
  group by a.d;
$$;
