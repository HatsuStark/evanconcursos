-- Aula falada da apostila: roteiro de professor de cada parte, escrito pela IA uma vez e reaproveitado por quem ouvir a
-- mesma apostila. Sem dados pessoais. Só o backend lê e grava (função guide-lesson). status 'failed': a parte não
-- passou na conferência e é lida pelas regras; não é gerada de novo até mudar a versão do prompt.
create table public.guide_lessons (
  cache_key text primary key,        -- sha256 de versão, modelo e material da parte
  guide_id uuid references public.study_guides(id) on delete cascade,
  part_key text not null,
  status text not null check (status in ('ok', 'failed')),
  text text,
  issues text[] not null default '{}',
  model text not null,
  prompt_version text not null,
  created_at timestamptz not null default now()
);
create index guide_lessons_guide on public.guide_lessons (guide_id);
alter table public.guide_lessons enable row level security;
