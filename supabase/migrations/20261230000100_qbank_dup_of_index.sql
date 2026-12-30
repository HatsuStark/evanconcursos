-- dup_of aponta para a própria tabela com "on delete set null": sem índice, apagar uma questão lia a tabela inteira atrás
-- de quem apontava para ela, e a limpeza das repetidas do banco próprio (141 de uma vez) estourava o tempo do comando.
create index if not exists qbank_questions_dup_of_idx on public.qbank_questions (dup_of) where dup_of is not null;
