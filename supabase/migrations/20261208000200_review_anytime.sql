-- Revisão livre: o estudante revisa um tema quando quiser, e a revisão sempre conta. A próxima data sai do dia em que
-- revisou (mesmas regras de etapas, fator adaptativo e dia da revisão semanal). Tema encerrado também pode ser revisado:
-- "esqueci" o reabre na etapa 1; "lembrei" ou "parcial" só registram e ele continua encerrado.
create or replace function public.theory_review_answer(p_id uuid, p_result text) returns date
language plpgsql security definer set search_path = '' as $$
declare
  v_days int[] := array[1, 7, 30];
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

  v_stage := case when r.status = 'done' then 1 else case p_result when 'lembrei' then r.stage + 1 when 'parcial' then r.stage else 1 end end;
  if v_stage <= 3 then
    v_due := public.theory_review_due(r.plan_id, greatest(1, round(v_days[v_stage] * case when p_result = 'esqueci' then 1 else public.review_factor(r.owner_id, r.session_id) end)::int));
    -- Revisões de 7 e 30 dias vão para o dia da revisão semanal.
    if v_stage >= 2 and v_due is not null then v_due := public.weekly_snap(r.plan_id, v_due); end if;
  end if;
  update public.theory_reviews set
    stage = least(v_stage, 3), due_on = coalesce(v_due, r.due_on), status = case when v_due is null then 'done' else 'pending' end,
    reviews = r.reviews + 1, last_result = p_result, last_reviewed_at = now()
  where id = p_id;
  return v_due;
end $$;
