-- Revisões voltadas à fixação (2026-12-27).
-- 1) Agenda até a prova: depois da 3ª revisão (30 dias) o tema não encerra mais; volta em 60, 120 e 240 dias (o teto),
--    sempre antes da prova. Só encerra quando não cabe mais revisão antes dela.
-- 2) Fila sem acúmulo: no dia da revisão semanal fica só o que cabe no bloco (cerca de 6 min por tema, depois das
--    questões da semana); o resto vai para as semanas seguintes, pela folga de cada uma. A 1ª revisão (1 dia) atrasada uma
--    semana ou mais vira a de 7 dias: a de amanhã já não tem razão de ser. O app chama theory_reviews_rebalance ao abrir.
-- 3) Cartões que errei: cada cartão marcado "Não lembrei" fica guardado (o conteúdo, para montar o baralho sem a
--    apostila) e volta sozinho em 1, 3 e 7 dias; lembrado na 3ª vez, sai.

-- 1) Agenda até a prova -----------------------------------------------------------------------------------------------
alter table public.theory_reviews drop constraint if exists theory_reviews_stage_check;
alter table public.theory_reviews add constraint theory_reviews_stage_check check (stage between 1 and 10);

create or replace function public.review_interval(p_stage int) returns int language sql immutable as $$
  select case when p_stage <= 1 then 1 when p_stage = 2 then 7 when p_stage = 3 then 30 else least(240, 30 * power(2, p_stage - 3)::int) end
$$;

-- lembrei: próxima etapa; parcial: repete a etapa; esqueci: volta para 1 dia. Encerrado (não cabe antes da prova, ou já
-- passou dela sem data nova): "esqueci" reabre na etapa 1, os outros só registram. Revisão livre: vale a qualquer hora.
create or replace function public.theory_review_answer(p_id uuid, p_result text) returns date
language plpgsql security definer set search_path = '' as $$
declare
  r public.theory_reviews;
  v_stage int;
  v_due date;
begin
  if auth.uid() is null then raise exception 'Entre na sua conta.' using errcode = '42501'; end if;
  if p_result is null or p_result not in ('lembrei', 'parcial', 'esqueci') then raise exception 'Resultado inválido.' using errcode = '22023'; end if;
  select * into r from public.theory_reviews where id = p_id and owner_id = auth.uid() for update;
  if not found then raise exception 'Revisão não encontrada.' using errcode = 'P0002'; end if;

  if r.status = 'done' and p_result <> 'esqueci' then
    update public.theory_reviews set reviews = r.reviews + 1, last_result = p_result, last_reviewed_at = now() where id = p_id;
    return null;
  end if;

  v_stage := least(10, case when r.status = 'done' then 1 else case p_result when 'lembrei' then r.stage + 1 when 'parcial' then r.stage else 1 end end);
  v_due := public.theory_review_due(r.plan_id, greatest(1, round(public.review_interval(v_stage) * case when p_result = 'esqueci' then 1 else public.review_factor(r.owner_id, r.session_id) end)::int));
  -- Da 2ª revisão em diante, a data vai para o dia da revisão semanal mais próximo.
  if v_stage >= 2 and v_due is not null then v_due := public.weekly_snap(r.plan_id, v_due); end if;
  update public.theory_reviews set
    stage = v_stage, due_on = coalesce(v_due, r.due_on), status = case when v_due is null then 'done' else 'pending' end,
    reviews = r.reviews + 1, last_result = p_result, last_reviewed_at = now()
  where id = p_id;
  return v_due;
end $$;

-- Encerrados pela regra antiga (3ª revisão feita) voltam como 4ª revisão, 60 dias depois da última, se couber antes da prova.
with d as (
  select tr.id, public.theory_review_due(tr.plan_id, greatest(1, coalesce(tr.last_reviewed_at::date, tr.due_on) + 60 - (now() at time zone 'America/Sao_Paulo')::date)) due
  from public.theory_reviews tr where tr.status = 'done'
)
update public.theory_reviews tr set stage = 4, status = 'pending', due_on = public.weekly_snap(tr.plan_id, d.due)
from d where d.id = tr.id and d.due is not null;

-- 2) Fila sem acúmulo -------------------------------------------------------------------------------------------------
-- Temas por revisão semanal: o tempo do bloco menos as questões da semana (3 min cada), a cerca de 6 min por tema.
-- O mesmo número de shared/domain/weekly-review.ts (THEME_MIN, PRACTICE_MIN_PER_QUESTION).
create or replace function public.weekly_theme_capacity(p_minutes int, p_goal int) returns int language sql immutable as $$
  select greatest(1, (coalesce(p_minutes, 0) - coalesce(p_goal, 0) * 3) / 6)
$$;

-- Devolve quantos temas mudaram de data. Sem revisão semanal aberta hoje, só a troca da 1ª revisão atrasada: nos dias
-- comuns a tela já mostra poucos temas, e os outros esperam a semanal. Plano sem nenhuma semanal pela frente: fica o que
-- cabe em um dia (5 temas) e o resto vai para os dias seguintes, 5 por dia.
create or replace function public.theory_reviews_rebalance(p_plan uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'America/Sao_Paulo')::date;
  v_open record;
  v_keep int;
  v_moved int := 0;
begin
  if auth.uid() is null or not exists (select 1 from public.study_plans where id = p_plan and owner_id = auth.uid()) then
    raise exception 'Plano não encontrado.' using errcode = '42501';
  end if;

  update public.theory_reviews set stage = 2
   where plan_id = p_plan and status = 'pending' and stage = 1 and due_on <= v_today - 7;

  select t.date, t.minutes, t.goal_questions, t.done_at into v_open from public.tasks t
   where t.plan_id = p_plan and t.kind = 'weekly_review' and t.superseded_in_version is null and t.date <= v_today
   order by t.date desc limit 1;

  if found and v_open.done_at is null then
    v_keep := public.weekly_theme_capacity(v_open.minutes, v_open.goal_questions);
    with w as (
      select t.date,
        sum(greatest(0, public.weekly_theme_capacity(t.minutes, t.goal_questions)
          - (select count(*) from public.theory_reviews x where x.plan_id = p_plan and x.status = 'pending' and x.due_on = t.date)))
          over (order by t.date) free_end
      from public.tasks t
      join public.study_plans p on p.id = t.plan_id
      join public.notices n on n.id = p.notice_id
      where t.plan_id = p_plan and t.kind = 'weekly_review' and t.superseded_in_version is null and t.done_at is null
        and t.date > v_today and (n.exam_date is null or t.date < n.exam_date)
    ),
    r as (
      select tr.id, row_number() over (order by (case tr.last_result when 'esqueci' then 7 when 'parcial' then 3 else 0 end) + (v_today - tr.due_on) desc, tr.due_on, tr.created_at) rn
      from public.theory_reviews tr where tr.plan_id = p_plan and tr.status = 'pending' and tr.due_on <= v_today
    ),
    pick as (
      select r.id, coalesce((select w.date from w where w.free_end >= r.rn - v_keep order by w.date limit 1), (select max(w.date) from w)) d
      from r where r.rn > v_keep
    )
    update public.theory_reviews tr set due_on = pick.d from pick where tr.id = pick.id and pick.d is not null;
    get diagnostics v_moved = row_count;
  elsif not exists (
    select 1 from public.tasks t where t.plan_id = p_plan and t.kind = 'weekly_review' and t.superseded_in_version is null and t.done_at is null and t.date >= v_today
  ) then
    with r as (
      select tr.id, row_number() over (order by (case tr.last_result when 'esqueci' then 7 when 'parcial' then 3 else 0 end) + (v_today - tr.due_on) desc, tr.due_on, tr.created_at) rn
      from public.theory_reviews tr where tr.plan_id = p_plan and tr.status = 'pending' and tr.due_on <= v_today
    )
    update public.theory_reviews tr set due_on = coalesce(public.theory_review_due(p_plan, ((r.rn - 1) / 5)::int), tr.due_on)
      from r where tr.id = r.id and r.rn > 5;
    get diagnostics v_moved = row_count;
  end if;
  return v_moved;
end $$;
revoke all on function public.theory_reviews_rebalance(uuid) from public, anon;
grant execute on function public.theory_reviews_rebalance(uuid) to authenticated;

-- 3) Cartões que errei ------------------------------------------------------------------------------------------------
create table public.missed_cards (
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  task_id uuid not null references public.tasks(id) on delete cascade,
  card_id text not null check (length(card_id) <= 80),
  card jsonb not null check (pg_column_size(card) <= 8000),
  box int not null default 0 check (box between 0 and 2),
  due_on date not null,
  missed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, task_id, card_id)
);
create index missed_cards_due_idx on public.missed_cards (owner_id, due_on);
alter table public.missed_cards enable row level security;
grant select, insert, update, delete on public.missed_cards to authenticated;
create policy "own rows: read" on public.missed_cards for select to authenticated using (owner_id = (select auth.uid()));
create policy "own rows: insert" on public.missed_cards for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "own rows: update" on public.missed_cards for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "own rows: delete" on public.missed_cards for delete to authenticated using (owner_id = (select auth.uid()));
