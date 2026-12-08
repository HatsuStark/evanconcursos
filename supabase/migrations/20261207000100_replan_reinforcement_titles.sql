-- A reorganização (replan em shared/domain/replan.ts) também trocava a matéria dos blocos de reforço e de revisão final
-- sem trocar o título ("Língua Portuguesa: questões dos pontos fracos" numa tarefa de Direito Processual Penal). O código
-- agora usa retitle ali também; aqui, as tarefas já gravadas passam a ter o nome da matéria certa (como em 20261121000100).
update public.tasks t
set title = ns.name || ': ' || substr(t.title, position(': ' in t.title) + 2)
from public.notice_subjects ns
where ns.id = t.subject_id
  and t.kind in ('consolidation', 'final_review')
  and (t.title like '%: questões dos pontos fracos' or t.title like '%: revisão final dos pontos fracos')
  and split_part(t.title, ': ', 1) <> ns.name;
