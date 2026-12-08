-- Mais mnemônicos do Acervo (tela Revisões): gerados uma vez por apostila (study-guide, ação 'more_mnemonics') e
-- compartilhados entre estudantes, como a própria apostila. Lista vazia = a IA não achou o que mnemonizar; não tenta de novo.
create table public.guide_mnemonics (
  guide_id uuid not null references public.study_guides(id) on delete cascade,
  prompt_version text not null,
  items jsonb not null default '[]',
  model text not null,
  created_at timestamptz not null default now(),
  primary key (guide_id, prompt_version)
);
alter table public.guide_mnemonics enable row level security;
grant select on public.guide_mnemonics to authenticated;
create policy "logged in: read" on public.guide_mnemonics for select to authenticated using (true);
