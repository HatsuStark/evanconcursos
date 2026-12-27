-- Baralho do dia, estilo Anki (2026-12-27): cada cartão da revisão curta de cada tema estudado tem a sua agenda, pelo
-- algoritmo FSRS (o do Anki atual, biblioteca ts-fsrs no app). Por dia, o que venceu mais poucos cartões novos, até
-- ~10 min; quatro botões (Errei, Difícil, Bom, Fácil). Substitui a revisão de tema com cartões: na revisão semanal cada
-- tema fica com os erros e um exercício (certo ou errado da IA ou o esquema).
-- deck_cards: o cartão (o conteúdo, para montar o baralho sem a apostila) e o estado do FSRS.
-- deck_reviews: cada resposta, para medir e, mais tarde, ajustar os parâmetros do FSRS a cada aluno.
-- missed_cards (Cartões que errei, de hoje mais cedo) entra no baralho como cartão novo e sai.

create table public.deck_cards (
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  task_id uuid not null references public.tasks(id) on delete cascade,
  card_id text not null check (length(card_id) <= 80),
  card jsonb not null check (pg_column_size(card) <= 8000),
  position int not null default 0,                 -- ordem do cartão no tema, para os novos entrarem na ordem da apostila
  due timestamptz not null default now(),
  stability double precision not null default 0,
  difficulty double precision not null default 0,
  scheduled_days int not null default 0,
  reps int not null default 0,
  lapses int not null default 0,
  learning_steps int not null default 0,
  state smallint not null default 0 check (state between 0 and 3), -- 0 novo, 1 aprendendo, 2 revisão, 3 reaprendendo
  last_review timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, task_id, card_id)
);
create index deck_cards_due_idx on public.deck_cards (owner_id, due);
alter table public.deck_cards enable row level security;
grant select, insert, update, delete on public.deck_cards to authenticated;
create policy "own rows: read" on public.deck_cards for select to authenticated using (owner_id = (select auth.uid()));
create policy "own rows: insert" on public.deck_cards for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "own rows: update" on public.deck_cards for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "own rows: delete" on public.deck_cards for delete to authenticated using (owner_id = (select auth.uid()));

create table public.deck_reviews (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  task_id uuid not null references public.tasks(id) on delete cascade,
  card_id text not null check (length(card_id) <= 80),
  rating smallint not null check (rating between 1 and 4),
  state smallint not null check (state between 0 and 3),   -- estado antes da resposta
  due timestamptz not null,                                -- próxima data depois da resposta
  stability double precision not null,
  difficulty double precision not null,
  scheduled_days int not null,
  answer_ms int check (answer_ms between 0 and 3600000),
  source text not null default 'deck' check (source in ('deck', 'theme')),
  reviewed_at timestamptz not null default now()
);
create index deck_reviews_owner_idx on public.deck_reviews (owner_id, reviewed_at desc);
alter table public.deck_reviews enable row level security;
grant select, insert on public.deck_reviews to authenticated;
create policy "own rows: read" on public.deck_reviews for select to authenticated using (owner_id = (select auth.uid()));
create policy "own rows: insert" on public.deck_reviews for insert to authenticated with check (owner_id = (select auth.uid()));

insert into public.deck_cards (owner_id, task_id, card_id, card)
  select owner_id, task_id, card_id, card - 'theme' from public.missed_cards
  on conflict do nothing;
drop table public.missed_cards;

-- Na revisão semanal, cada tema agora é só exercício e erros (os cartões ficaram no baralho): cerca de 3 min por tema.
create or replace function public.weekly_theme_capacity(p_minutes int, p_goal int) returns int language sql immutable as $$
  select greatest(1, (coalesce(p_minutes, 0) - coalesce(p_goal, 0) * 3) / 3)
$$;
