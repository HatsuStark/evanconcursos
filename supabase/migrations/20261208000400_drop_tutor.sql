-- Fim da Aula guiada (2026-12-08): a apostila já traz casos e perguntas no meio do texto, e a aba quase não era usada.
-- Apaga as aulas em cache, as sessões, os conceitos e a revisão espaçada deles, e os jobs de aula.
drop trigger if exists tutor_concepts_weekly_snap on public.tutor_concepts;
drop function if exists public.tutor_concept_snap();
drop table if exists public.tutor_concepts;
drop table if exists public.tutor_sessions;
drop table if exists public.tutor_lessons;

drop index if exists public.ai_jobs_tutor_running_idx;
delete from public.ai_jobs where kind = 'tutor_lesson';
alter table public.ai_jobs drop constraint if exists ai_jobs_kind_check;
alter table public.ai_jobs add constraint ai_jobs_kind_check check (kind in ('notice_extract', 'plan_design', 'study_guide'));
