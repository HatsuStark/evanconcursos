-- (1) Quantos comentários a questão tem, para a aba "Comentários" mostrar o número também antes de responder (o texto
-- continua liberado só depois da resposta, por comments_list). Escondidos por denúncia não contam.
create or replace function public.comments_count(p_qid text) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.question_comments where qid = p_qid and not hidden;
$$;
revoke all on function public.comments_count(text) from public, anon;
grant execute on function public.comments_count(text) to authenticated;

-- (2) Erro na questão relatado pelo estudante, antes ou depois de responder: entra nos relatos (/relatos) como tipo
-- "questao", com o id da questão, o motivo e se ele já tinha respondido. Gravado só pela função "feedback".
alter table public.feedback drop constraint feedback_kind_check;
alter table public.feedback add constraint feedback_kind_check check (kind in ('bug', 'sugestao', 'outro', 'questao'));
alter table public.feedback
  add column qid text check (char_length(qid) <= 100),
  add column reason text check (reason in ('gabarito', 'enunciado', 'alternativas', 'desatualizada', 'fora_tema', 'exibicao', 'outro')),
  add column answered boolean;
create index feedback_qid_idx on public.feedback (qid) where qid is not null;
