-- Questão repetida com outro id (mesma prova para vários cargos, alternativas embaralhadas): a cópia fica marcada.
begin;
select no_plan();

insert into public.qbank_questions (qid, payload, gabarito) values
  ('pgtap-dup-1', '{"enunciado":"<p>Teste pgTAP: voz passiva em</p>","alternativas":[{"letra":"A","texto":"<p>Um zeta.</p>","imagens":[]},{"letra":"B","texto":"Dois zeta","imagens":[]}],"textos":["<p>Texto base</p>"],"anexos":[]}', 'A');
insert into public.qbank_questions (qid, payload, gabarito) values
  ('pgtap-dup-2', '{"enunciado":"<p style=\"x\">Teste pgTAP: voz passiva em</p>","alternativas":[{"letra":"A","texto":"Dois zeta","imagens":[]},{"letra":"B","texto":"<p>Um zeta.</p>","imagens":[]}],"textos":["<p style=\"y\">Texto <b>base</b></p>"],"anexos":[]}', 'B'),
  ('pgtap-dup-3', '{"enunciado":"<p>Teste pgTAP: voz passiva em</p>","alternativas":[{"letra":"A","texto":"Dois zeta","imagens":[]},{"letra":"B","texto":"Um zeta","imagens":[]}],"textos":["<p>Outro texto</p>"],"anexos":[]}', 'B'),
  ('ia-pgtap-dup', '{"enunciado":"<p>Teste pgTAP: voz passiva em</p>","alternativas":[{"letra":"A","texto":"<p>Um zeta.</p>","imagens":[]},{"letra":"B","texto":"Dois zeta","imagens":[]}],"textos":["<p>Texto base</p>"],"anexos":[]}', 'A');

select is((select dup_of from public.qbank_questions where qid = 'pgtap-dup-1'), null, 'a primeira vale');
select is((select dup_of from public.qbank_questions where qid = 'pgtap-dup-2'), 'pgtap-dup-1', 'mesma questão com outra formatação e ordem: cópia');
select is((select dup_of from public.qbank_questions where qid = 'pgtap-dup-3'), null, 'texto de apoio diferente: outra questão');
select is((select dup_of from public.qbank_questions where qid = 'ia-pgtap-dup'), null, 'inédita da IA não é marcada');

-- Reinserir a mesma (upsert sem efeito) não muda nada; apagar a que vale solta a cópia.
insert into public.qbank_questions (qid, payload, gabarito) values ('pgtap-dup-1', '{"enunciado":"y"}', 'A') on conflict (qid) do nothing;
select is((select dup_of from public.qbank_questions where qid = 'pgtap-dup-1'), null, 'upsert ignorado não marca a própria');
delete from public.qbank_questions where qid = 'pgtap-dup-1';
select is((select dup_of from public.qbank_questions where qid = 'pgtap-dup-2'), null, 'apagar a que vale solta a cópia');

select * from finish();
rollback;
