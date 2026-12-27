-- Fila sem acúmulo (theory_reviews_rebalance) e baralho do dia (deck_cards, deck_reviews).
begin;
select no_plan();
insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000d1', 'ret-a@test.local'), ('00000000-0000-4000-8000-0000000000d2', 'ret-b@test.local');
create function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
end $$;
create function pg_temp.today() returns date language sql as $$ select (now() at time zone 'America/Sao_Paulo')::date $$;

insert into public.notices (id, owner_id, title, status) values ('d0000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d1', 'Sem data', 'reviewed');
insert into public.notice_subjects (id, owner_id, notice_id, name) values ('d1000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d1', 'd0000000-0000-4000-8000-000000000001', 'Penal');
insert into public.study_plans (id, owner_id, notice_id, name) values ('d2000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d1', 'd0000000-0000-4000-8000-000000000001', 'P');
insert into public.plan_versions (id, owner_id, plan_id, number, inputs) values ('d3000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d1', 'd2000000-0000-4000-8000-000000000001', 1, '{}');
-- 12 temas estudados, todos com revisão vencida há 3 dias (o 1º, na etapa 1, vencido há 10 dias).
insert into public.study_sessions (id, owner_id, plan_version_id, subject_id, position, title)
  select ('d4000000-0000-4000-8000-0000000000' || lpad(i::text, 2, '0'))::uuid, '00000000-0000-4000-8000-0000000000d1', 'd3000000-0000-4000-8000-000000000001', 'd1000000-0000-4000-8000-000000000001', i, 'Tema ' || i
  from generate_series(1, 12) i;
insert into public.tasks (id, owner_id, plan_id, date, kind, title, subject_id, session_id, created_in_version)
  select ('d5000000-0000-4000-8000-0000000000' || lpad(i::text, 2, '0'))::uuid, '00000000-0000-4000-8000-0000000000d1', 'd2000000-0000-4000-8000-000000000001', '2026-01-01', 'theory', 'Tema ' || i,
    'd1000000-0000-4000-8000-000000000001', ('d4000000-0000-4000-8000-0000000000' || lpad(i::text, 2, '0'))::uuid, 'd3000000-0000-4000-8000-000000000001'
  from generate_series(1, 12) i;
-- Revisões semanais: hoje e nas duas semanas seguintes, 15 min sem questões = 5 temas cada (3 min por tema).
insert into public.tasks (id, owner_id, plan_id, date, kind, title, minutes, created_in_version) values
  ('d6000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000d1', 'd2000000-0000-4000-8000-000000000001', pg_temp.today(), 'weekly_review', 'Revisão da semana', 15, 'd3000000-0000-4000-8000-000000000001'),
  ('d6000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-0000000000d1', 'd2000000-0000-4000-8000-000000000001', pg_temp.today() + 7, 'weekly_review', 'Revisão da semana', 15, 'd3000000-0000-4000-8000-000000000001'),
  ('d6000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-0000000000d1', 'd2000000-0000-4000-8000-000000000001', pg_temp.today() + 14, 'weekly_review', 'Revisão da semana', 15, 'd3000000-0000-4000-8000-000000000001');
insert into public.theory_reviews (owner_id, plan_id, task_id, session_id, stage, due_on)
  select '00000000-0000-4000-8000-0000000000d1', 'd2000000-0000-4000-8000-000000000001', ('d5000000-0000-4000-8000-0000000000' || lpad(i::text, 2, '0'))::uuid,
    ('d4000000-0000-4000-8000-0000000000' || lpad(i::text, 2, '0'))::uuid, case when i = 1 then 1 else 2 end, pg_temp.today() - case when i = 1 then 10 else 3 end
  from generate_series(1, 12) i;

select is(public.weekly_theme_capacity(90, 15), 15, '90 min com 15 questões: 15 temas');

select pg_temp.as_user('00000000-0000-4000-8000-0000000000d2');
select throws_ok($$select public.theory_reviews_rebalance('d2000000-0000-4000-8000-000000000001')$$, '42501', null, 'outro usuário não mexe no plano');

select pg_temp.as_user('00000000-0000-4000-8000-0000000000d1');
select is(public.theory_reviews_rebalance('d2000000-0000-4000-8000-000000000001'), 7, 'sete temas mudam de semana');
select is((select count(*) from public.theory_reviews where due_on <= pg_temp.today()), 5::bigint, 'hoje fica o que cabe no bloco');
select is((select count(*) from public.theory_reviews where due_on = pg_temp.today() + 7), 5::bigint, 'semana seguinte recebe a capacidade dela');
select is((select count(*) from public.theory_reviews where due_on = pg_temp.today() + 14), 2::bigint, 'o resto vai para a outra');
select is((select stage from public.theory_reviews where task_id = 'd5000000-0000-4000-8000-000000000001'), 2, '1ª revisão atrasada uma semana vira a de 7 dias');
select is((select due_on from public.theory_reviews where task_id = 'd5000000-0000-4000-8000-000000000001'), pg_temp.today() - 10, 'o mais atrasado fica para hoje');
select is(public.theory_reviews_rebalance('d2000000-0000-4000-8000-000000000001'), 0, 'chamar de novo não muda nada');

-- Baralho do dia: cada um só vê e grava os seus cartões e respostas.
select lives_ok($$insert into public.deck_cards (task_id, card_id, card) values ('d5000000-0000-4000-8000-000000000002', 'cloze-x', '{"front":"f","type":"cloze"}')$$, 'grava o cartão');
select lives_ok($$insert into public.deck_reviews (task_id, card_id, rating, state, due, stability, difficulty, scheduled_days) values ('d5000000-0000-4000-8000-000000000002', 'cloze-x', 3, 0, now() + interval '10 minutes', 2.3, 5, 0)$$, 'grava a resposta');
select pg_temp.as_user('00000000-0000-4000-8000-0000000000d2');
select is((select count(*) from public.deck_cards) + (select count(*) from public.deck_reviews), 0::bigint, 'B não vê cartões nem respostas de A');
select throws_ok($$insert into public.deck_cards (owner_id, task_id, card_id, card) values ('00000000-0000-4000-8000-0000000000d1', 'd5000000-0000-4000-8000-000000000002', 'y', '{}')$$, '42501', null, 'B não grava em nome de A');
select throws_ok($$update public.deck_reviews set rating = 4$$, '42501', null, 'resposta gravada não muda');

select * from finish();
rollback;
