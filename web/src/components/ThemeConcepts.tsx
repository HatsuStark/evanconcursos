import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, GraduationCap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { applyAnswer, isStrong, progress, reportQuestion, type AnswerLog, type TutorLesson, type TutorState } from '../../../shared/domain/tutor.ts';
import { fetchReview, saveReviewConcepts, type ConceptRow } from '../lib/tutor.ts';
import { TutorQuestionCard } from './TutorQuestion.tsx';

type Run = TutorState & { lesson: TutorLesson };

// Conceitos da Aula guiada dentro da revisão: uma pergunta nova por conceito, e cada resposta reagenda o conceito.
// taskId: os do tema (até 3, os que pedem mais atenção, sem olhar a data). keys: esses conceitos (os soltos de uma
// matéria; até 3). Sem os dois: os vencidos (revisão da semana, até 8). Falhou ao preparar: segue.
export function ThemeConcepts({ planId, taskId, keys, rows, examDate, next, hint }: {
  planId: string; taskId?: string; keys?: string[]; rows: ConceptRow[]; examDate: string | null; next: { label: string; onClick: () => void }; hint?: string;
}) {
  const keyList = keys?.join('|') ?? '';
  const qc = useQueryClient();
  const [run, setRun] = useState<Run | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const saving = useRef(false);

  useEffect(() => {
    let off = false;
    fetchReview(planId, taskId ? { taskId } : keyList ? { keys: keyList.split('|') } : {}).then((r) => {
      if (off) return;
      if (!r.questions.length) { setError('Não deu para preparar as perguntas dos conceitos agora.'); return; }
      setRun({ v: 1, queue: r.questions.map((q) => q.id), logs: [], skipped: [], reported: [], known: [], lesson: { titulo: 'Conceitos do tema', conceitos: r.concepts, questoes: r.questions } });
    }).catch((e) => { if (!off) setError((e as Error).message); });
    return () => { off = true; };
  }, [planId, taskId, keyList]);

  // Fim: reagenda os conceitos respondidos.
  useEffect(() => {
    if (!run || run.queue.length || shown || done || saving.current) return;
    saving.current = true;
    const keys = new Set(run.lesson.conceitos.map((c) => c.id));
    saveReviewConcepts(rows.filter((c) => keys.has(c.concept_key)), run.lesson, run.logs, examDate)
      .then(() => qc.invalidateQueries({ queryKey: ['tutor-concepts'] }))
      .catch((e) => setError((e as Error).message))
      .finally(() => { saving.current = false; setDone(true); });
  }, [run, shown, done, rows, examDate, qc]);

  const head = (
    <div className="daily-review-head">
      <GraduationCap size={20} style={{ color: 'var(--violet)' }} />
      <div style={{ flex: 1, minWidth: 200 }}>
        <strong>Conceitos da Aula guiada</strong>
        <div className="muted small">{run ? `${progress(run).done} de ${progress(run).total} · perguntas novas, sem pistas` : (hint ?? 'Perguntas novas sobre o que você aprendeu na aula deste tema')}</div>
      </div>
      {!done && <button className="btn ghost sm" onClick={next.onClick}>Pular</button>}
    </div>
  );

  if (done && run) {
    const strong = run.logs.filter(isStrong).length;
    return (
      <div className="glass card grid" style={{ gap: 12 }}>
        {head}
        <p className="muted" style={{ margin: 0 }}>{strong} de {run.logs.length} lembrados sem ajuda. O que escapou volta em outra revisão, com outra pergunta.</p>
        {error && <p className="error" style={{ margin: 0 }}>{error}</p>}
        <button className="btn" style={{ justifySelf: 'start' }} onClick={next.onClick}>{next.label} <ChevronRight size={16} /></button>
      </div>
    );
  }
  if (!run) {
    return (
      <div className="glass card grid" style={{ gap: 12 }}>
        {head}
        {error
          ? <><p className="muted" style={{ margin: 0 }}>{error}</p><button className="btn" style={{ justifySelf: 'start' }} onClick={next.onClick}>{next.label} <ChevronRight size={16} /></button></>
          : <div className="tutor-wait"><span className="spinner" /> <span>Preparando perguntas novas e conferindo os gabaritos…</span></div>}
      </div>
    );
  }
  const q = run.lesson.questoes.find((x) => x.id === (shown ?? run.queue[0]));
  const answer = (log: AnswerLog) => { setShown(log.qid); setRun({ ...run, ...applyAnswer(run, run.lesson, log) }); };
  return (
    <div className="grid" style={{ gap: 12 }}>
      <div className="glass card">{head}</div>
      {q ? <TutorQuestionCard key={q.id} q={q} pool={run.lesson.questoes} concept={run.lesson.conceitos.find((c) => c.id === q.conceito)}
          subject={rows.find((c) => c.concept_key === q.conceito)?.context.subject ?? ''} lessonKey={null} taskId={null}
          onAnswer={answer} onNext={() => setShown(null)} onReported={() => { setShown(null); setRun({ ...run, ...reportQuestion(run, q.id) }); }} />
        : <div className="glass card"><div className="spinner" /></div>}
    </div>
  );
}
