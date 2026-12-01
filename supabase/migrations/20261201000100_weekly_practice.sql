-- Questões da semana: etapa da revisão semanal com questões inéditas dos temas já estudados (os da semana primeiro), sem
-- tempo e com dicas (shared/domain/weekly-practice.ts; função questions, `mode: 'mixed'`). A meta fica em
-- tasks.goal_questions da tarefa weekly_review (até 30, pelo tempo: shared/domain/scheduler.ts, practiceGoal).
-- 1) answer_question: na revisão semanal, a questão que vem com o tema (p_session, do estudante e do mesmo plano) conta
--    como questão do cronograma nesse tema; sem tema, continua sendo revisão do caderno de erros.
-- 2) add_weekly_practice: nos planos atuais, as revisões semanais futuras (fora da reta final) ganham até 1h30, tirada do
--    reforço do mesmo dia (até sobrar 30 min) e da teoria (até sobrar 45 min). Nenhuma sessão sai do lugar: o edital
--    continua coberto. A meta sai do tempo final da tarefa.

create function public.practice_goal(p_minutes int) returns int
language sql immutable set search_path = '' as $$
  select least(30, greatest(0, round((p_minutes - least(90, greatest(45, round(p_minutes * 0.4 / 5) * 5))) / 3.0)))::int;
$$;

drop function public.answer_question(text, text, uuid, text, uuid);
create function public.answer_question(p_qid text, p_chosen text, p_task uuid default null, p_context text default 'free', p_session uuid default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  t record;
  s record;
  v_session uuid;
begin
  if v_uid is null then raise exception 'Entre na sua conta.' using errcode = '42501'; end if;
  if p_task is not null then
    select plan_id, session_id, subject_id, kind into t from public.tasks where id = p_task and owner_id = v_uid;
    if not found then raise exception 'Tarefa não encontrada.' using errcode = 'P0002'; end if;
    if t.kind = 'weekly_review' then
      -- Questões da semana: a resposta conta para o tema de onde a questão veio.
      if p_session is not null then
        select ss.id, ss.subject_id into s from public.study_sessions ss join public.plan_versions v on v.id = ss.plan_version_id
        where ss.id = p_session and ss.owner_id = v_uid and v.plan_id = t.plan_id;
        if found then return public.record_answer_for(v_uid, p_qid, p_chosen, 'plan', t.plan_id, p_task, s.id, s.subject_id, null); end if;
      end if;
      return public.record_answer_for(v_uid, p_qid, p_chosen, 'review', t.plan_id, p_task, null, null, null);
    end if;
    v_session := t.session_id;
    if p_session is not null then
      select id into v_session from public.study_sessions where id = p_session and owner_id = v_uid and subject_id = t.subject_id;
      v_session := coalesce(v_session, t.session_id);
    end if;
    return public.record_answer_for(v_uid, p_qid, p_chosen, 'plan', t.plan_id, p_task, v_session, t.subject_id, null);
  end if;
  return public.record_answer_for(v_uid, p_qid, p_chosen, case when p_context = 'review' then 'review' else 'free' end, public.active_plan_for(v_uid));
end $$;
revoke all on function public.answer_question(text, text, uuid, text, uuid) from public, anon;
grant execute on function public.answer_question(text, text, uuid, text, uuid) to authenticated;

-- p_plan nulo: todos os planos. Só mexe em revisão semanal futura, aberta, atual e ainda sem meta (rodar de novo não soma).
create function public.add_weekly_practice(p_plan uuid default null) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  w record;
  o record;
  v_left int;
  v_cut int;
  v_n int := 0;
begin
  for w in
    select t.id, t.plan_id, t.date, t.minutes from public.tasks t
    where t.kind = 'weekly_review' and t.superseded_in_version is null and t.done_at is null and t.goal_questions = 0
      and t.date > v_today and (p_plan is null or t.plan_id = p_plan)
      -- Reta final (pente-fino e revisão final no dia): fica como está.
      and not exists (select 1 from public.tasks f where f.plan_id = t.plan_id and f.date = t.date and f.superseded_in_version is null and f.kind in ('pente_fino', 'final_review'))
  loop
    v_left := 90;
    for o in
      select x.id, x.kind, x.minutes, x.goal_questions from public.tasks x
      where x.plan_id = w.plan_id and x.date = w.date and x.superseded_in_version is null and x.done_at is null and x.kind in ('consolidation', 'theory')
      order by x.kind = 'theory', x.minutes desc
    loop
      exit when v_left <= 0;
      v_cut := least(v_left, greatest(0, o.minutes - case when o.kind = 'theory' then 45 else 30 end));
      continue when v_cut = 0;
      update public.tasks set minutes = o.minutes - v_cut,
        goal_questions = case when o.goal_questions > 0 then greatest(5, round(o.goal_questions * (o.minutes - v_cut)::numeric / o.minutes))::int else 0 end
      where id = o.id;
      v_left := v_left - v_cut;
    end loop;
    update public.tasks set minutes = w.minutes + 90 - v_left, goal_questions = public.practice_goal(w.minutes + 90 - v_left) where id = w.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;
revoke all on function public.add_weekly_practice(uuid) from public, anon, authenticated;

select public.add_weekly_practice();
