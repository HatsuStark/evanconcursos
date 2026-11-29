-- Revisão em áudio na reta final: além da revisão semanal, a véspera e os blocos de revisão final.
-- mode: weekly (revisão semanal comum), final (revisão semanal na reta final, sem teoria nova), eve (véspera: curta e
-- calma, sem conteúdo novo) e pills (bloco de revisão final: pílulas de ~3 min, uma por tema da matéria do bloco).
alter table public.audio_reviews add column mode text not null default 'weekly' check (mode in ('weekly', 'final', 'eve', 'pills'));

-- Pílulas: 3 a 5 de ~3 min (9, 12 ou 15 min); véspera: 10 min.
alter table public.audio_reviews drop constraint audio_reviews_duration_min_check;
alter table public.audio_reviews add constraint audio_reviews_duration_min_check check (duration_min in (9, 10, 12, 15, 20, 30));

comment on column public.audio_reviews.task_id is 'tarefa de revisão semanal, de véspera ou de revisão final';
create index audio_reviews_mode_idx on public.audio_reviews (owner_id, plan_id, mode, created_at desc);
