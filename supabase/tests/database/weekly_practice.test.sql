-- Questões da semana: resposta com o tema conta para ele; planos atuais ganham a etapa sem tirar sessão do lugar.
begin;
select no_plan();
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000d8', 'practice@test.local'),
  ('00000000-0000-4000-8000-0000000000d9', 'other@test.local');
create function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
end $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'America/Sao_Paulo')::date $$;

insert into public.notices (id, owner_id, title, status) values
  ('d8000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d8', 'E', 'reviewed');
insert into public.notice_subjects (id, owner_id, notice_id, name) values
  ('d8100000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d8', 'd8000000-0000-4000-8000-000000000001', 'Penal');
insert into public.study_plans (id, owner_id, notice_id, name) values
  ('d8200000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d8', 'd8000000-0000-4000-8000-000000000001', 'P');
insert into public.plan_versions (id, owner_id, plan_id, number, inputs) values
  ('d8300000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d8', 'd8200000-0000-4000-8000-000000000001', 1, '{}');
insert into public.study_sessions (id, owner_id, plan_version_id, subject_id, position, title) values
  ('d8400000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d8', 'd8300000-0000-4000-8000-000000000001', 'd8100000-0000-4000-8000-000000000001', 1, 'Dolo');
insert into public.tasks (id, owner_id, plan_id, date, kind, title, minutes, goal_questions, subject_id, session_id, created_in_version) values
  -- Hoje: revisão semanal aberta (onde as questões são respondidas).
  ('d8500000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d8', 'd8200000-0000-4000-8000-000000000001', pg_temp.today(), 'weekly_review', 'Revisão da semana', 180, 30, null, null, 'd8300000-0000-4000-8000-000000000001'),
  -- Daqui a 7 dias: revisão de 90 min + teoria de 150 min no mesmo dia.
  ('d8500000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-0000000000d8', 'd8200000-0000-4000-8000-000000000001', pg_temp.today() + 7, 'weekly_review', 'Revisão da semana', 90, 0, null, null, 'd8300000-0000-4000-8000-000000000001'),
  ('d8500000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-0000000000d8', 'd8200000-0000-4000-8000-000000000001', pg_temp.today() + 7, 'theory', 'Dolo', 150, 20, 'd8100000-0000-4000-8000-000000000001', 'd8400000-0000-4000-8000-000000000001', 'd8300000-0000-4000-8000-000000000001'),
  -- Daqui a 14 dias: o dia todo é da revisão (dia curto).
  ('d8500000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-0000000000d8', 'd8200000-0000-4000-8000-000000000001', pg_temp.today() + 14, 'weekly_review', 'Revisão da semana', 60, 0, null, null, 'd8300000-0000-4000-8000-000000000001'),
  -- Reta final: fica como está.
  ('d8500000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-0000000000d8', 'd8200000-0000-4000-8000-000000000001', pg_temp.today() + 21, 'weekly_review', 'Revisão da semana', 90, 0, null, null, 'd8300000-0000-4000-8000-000000000001'),
  ('d8500000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-0000000000d8', 'd8200000-0000-4000-8000-000000000001', pg_temp.today() + 21, 'pente_fino', 'Pente-fino', 120, 10, 'd8100000-0000-4000-8000-000000000001', null, 'd8300000-0000-4000-8000-000000000001');

select is(public.practice_goal(180), 30, 'meta: 3 h dá 30 questões');
select is(public.practice_goal(120), 23, 'meta: 2 h dá 23 questões (como no scheduler)');
select is(public.practice_goal(60), 5, 'meta: 1 h dá 5 questões');

select is(public.add_weekly_practice('d8200000-0000-4000-8000-000000000001'), 2, 'as duas revisões futuras fora da reta final (hoje e a da reta final ficam de fora)');
select is((select minutes from public.tasks where id = 'd8500000-0000-4000-8000-000000000002'), 180, 'revisão ganha 1h30');
select is((select goal_questions from public.tasks where id = 'd8500000-0000-4000-8000-000000000002'), 30, 'e a meta de 30 questões');
select is((select minutes from public.tasks where id = 'd8500000-0000-4000-8000-000000000003'), 60, 'teoria do dia cede o tempo, sem sair do lugar');
select is((select goal_questions from public.tasks where id = 'd8500000-0000-4000-8000-000000000003'), 8, 'meta da teoria proporcional ao tempo');
select is((select (minutes, goal_questions) from public.tasks where id = 'd8500000-0000-4000-8000-000000000004'), (60, 5), 'dia curto: meta pelo tempo do dia');
select is((select goal_questions from public.tasks where id = 'd8500000-0000-4000-8000-000000000005'), 0, 'reta final: sem questões da semana');
select is((select minutes from public.tasks where id = 'd8500000-0000-4000-8000-000000000001'), 180, 'revisão de hoje não muda');
select is(public.add_weekly_practice('d8200000-0000-4000-8000-000000000001'), 0, 'rodar de novo não soma');

insert into public.qbank_questions (qid, payload, gabarito, materia, assunto) values
  ('wp-q1', '{"enunciado":"2+2?","alternativas":[{"letra":"A","texto":"3"},{"letra":"B","texto":"4"}]}', 'B', 'Penal', 'Dolo'),
  ('wp-q2', '{"enunciado":"3+3?","alternativas":[{"letra":"A","texto":"6"},{"letra":"B","texto":"5"}]}', 'A', 'Penal', 'Dolo'),
  ('wp-q3', '{"enunciado":"1+1?","alternativas":[{"letra":"A","texto":"2"},{"letra":"B","texto":"3"}]}', 'A', 'Penal', 'Dolo');

select pg_temp.as_user('00000000-0000-4000-8000-0000000000d8');
select public.answer_question('wp-q1', 'A', 'd8500000-0000-4000-8000-000000000001', 'plan', 'd8400000-0000-4000-8000-000000000001');
select is((select (context, session_id, subject_id, task_id) from public.question_attempts where qid = 'wp-q1'),
  ('plan'::text, 'd8400000-0000-4000-8000-000000000001'::uuid, 'd8100000-0000-4000-8000-000000000001'::uuid, 'd8500000-0000-4000-8000-000000000001'::uuid),
  'questão da semana conta para o tema dela, na tarefa da revisão');
select is((select due_on from public.error_book where qid = 'wp-q1'), current_date + 1, 'errada vai para o caderno como no cronograma');
select public.answer_question('wp-q2', 'A', 'd8500000-0000-4000-8000-000000000001', 'review');
select is((select (context, session_id) from public.question_attempts where qid = 'wp-q2'), ('review'::text, null::uuid), 'sem tema: revisão do caderno, como antes');
select public.answer_question('wp-q3', 'A', 'd8500000-0000-4000-8000-000000000001', 'plan', 'd8400000-0000-4000-8000-0000000000ff');
select is((select context from public.question_attempts where qid = 'wp-q3'), 'review', 'tema que não é do plano é ignorado');

select pg_temp.as_user('00000000-0000-4000-8000-0000000000d9');
select throws_ok($$select public.add_weekly_practice()$$, '42501', null, 'troca nos planos não é pública');

select * from finish();
rollback;
