-- Questão repetida com outro id: a mesma prova aplicada a vários cargos (ex.: VUNESP ALE-SP 2022, 11 cargos) vem da Quest
-- uma vez por cargo, com as alternativas embaralhadas, e o aluno recebia a mesma questão várias vezes na mesma prática.
-- O mesmo vale entre o banco próprio e a Quest. As cópias da Quest não podem ser apagadas (a busca seguinte as grava de
-- novo), então ficam marcadas: dup_of aponta para a que vale, e a escolha de questões só serve as que não têm dup_of.
-- Chave de conteúdo: enunciado, alternativas em qualquer ordem (com as imagens), textos de apoio e anexos, sem formatação,
-- em minúsculas, sem pontuação nem espaços. Imagens entram pelo endereço.

-- O índice e a marcação das cópias já gravadas passam por todo o banco: o tempo limite padrão das consultas não basta,
-- e só esta migração o dispensa (vale até o fim da transação).
set local statement_timeout = 0;

create or replace function public.qbank_norm(h text) returns text language sql immutable parallel safe as $$
  select regexp_replace(lower(regexp_replace(regexp_replace(coalesce(h, ''), '<img[^>]*src="([^"]*)"[^>]*>', ' \1 ', 'gi'),
    '<[^>]+>|&nbsp;', '', 'g')), '[^[:alnum:]]+', '', 'g')
$$;

create or replace function public.qbank_content_key(p jsonb) returns text language sql immutable parallel safe as $$
  select md5(public.qbank_norm(p->>'enunciado')
    || '#' || coalesce((select string_agg(public.qbank_norm(a->>'texto') || coalesce((a->'imagens')::text, ''), '|' order by public.qbank_norm(a->>'texto'), coalesce((a->'imagens')::text, ''))
         from jsonb_array_elements(case when jsonb_typeof(p->'alternativas') = 'array' then p->'alternativas' else '[]'::jsonb end) a), '')
    || '#' || coalesce((select string_agg(public.qbank_norm(t #>> '{}'), '|' order by 1)
         from jsonb_array_elements(case when jsonb_typeof(p->'textos') = 'array' then p->'textos' else '[]'::jsonb end) t), '')
    || '#' || coalesce((p->'anexos')::text, ''))
$$;

alter table public.qbank_questions add column if not exists dup_of text references public.qbank_questions (qid) on delete set null;
create index if not exists qbank_questions_content_key_idx on public.qbank_questions (public.qbank_content_key(payload));

-- Questão nova igual a uma que já está no banco: vira cópia da que vale. Nas inéditas da IA não se aplica.
create or replace function public.qbank_mark_dup() returns trigger language plpgsql as $$
begin
  if new.qid like 'ia-%' then return new; end if;
  select q.qid into new.dup_of from public.qbank_questions q
   where public.qbank_content_key(q.payload) = public.qbank_content_key(new.payload)
     and q.qid <> new.qid and q.dup_of is null and q.qid not like 'ia-%'
   order by q.qid like 'own-%' desc, q.fetched_at, q.qid limit 1;
  return new;
end $$;
drop trigger if exists qbank_mark_dup on public.qbank_questions;
create trigger qbank_mark_dup before insert on public.qbank_questions for each row execute function public.qbank_mark_dup();

-- As que já estão no banco: em cada grupo vale a do banco próprio, senão a mais antiga. A chave das ~110 mil questões é
-- calculada uma vez.
create temp table qbank_keys on commit drop as
  select qid, fetched_at, public.qbank_content_key(payload) key from public.qbank_questions where qid not like 'ia-%';
create temp table qbank_canon on commit drop as
  select qid, canon from (
    select qid, first_value(qid) over (partition by key order by qid like 'own-%' desc, fetched_at, qid) canon
    from qbank_keys where key in (select key from qbank_keys group by key having count(*) > 1)
  ) x where canon <> qid;
update public.qbank_questions q set dup_of = c.canon from qbank_canon c where q.qid = c.qid;

analyze public.qbank_questions;
