import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, ChevronRight, SkipForward } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { wholeThemeTitle } from '../../../shared/domain/parts.ts';
import { trainingQueue } from '../../../shared/domain/theory-reviews.ts';
import { QuestionsPanel } from '../components/QuestionsPanel.tsx';
import { Shell } from '../components/Shell.tsx';
import { ThemeCards } from '../components/WeeklySession.tsx';
import { looseErrors, themeErrors } from '../lib/practice.ts';
import { useReviewToday } from '../lib/reviewToday.ts';
import type { TheoryReview } from '../lib/theoryReviews.ts';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
type Part = 'cards' | 'errors';
const PART_LABEL: Record<Part, string> = { cards: 'cartões', errors: 'questões que você errou' };

// Sessão da tela Revisões, em modo foco: um tema depois do outro e o placar no fim. Em cada tema: os cartões da revisão
// curta e as questões que o aluno errou nele (sem os erros, o exercício do tema entra no lugar). Toda revisão conta, a qualquer hora.
// Sem parâmetro: as sugeridas para hoje (dailyReviews). ?materia=<id|todas>: os 5 temas mais fracos e, no fim, os erros
// soltos da matéria (os que não pertencem a nenhum tema com revisão). ?tema=<id>: um tema.
// A fila é montada uma vez, ao abrir: registrar uma revisão não a embaralha no meio.
export function ReviewSessionPage() {
  const [params] = useSearchParams();
  const r = useReviewToday();
  const [steps, setSteps] = useState<TheoryReview[] | null>(null);
  const [i, setI] = useState(0);
  const [looseDone, setLooseDone] = useState(false);
  const scores = useRef(new Map<number, [number, number]>());
  const top = useRef<HTMLDivElement>(null);
  const subject = params.get('materia'), single = params.get('tema');
  const rows = r.reviews.data;

  useEffect(() => {
    if (steps || !rows || !r.active.data) return; // sem o plano, a revisão semanal ainda não é conhecida
    if (single) setSteps(rows.filter((x) => x.id === single));
    else if (subject) setSteps(trainingQueue(subject === 'todas' ? rows : rows.filter((x) => x.task.subject_id === subject), r.today));
    else setSteps(r.themes);
  }, [rows, steps, single, subject, r.today, r.themes, r.active.data]);
  useEffect(() => { top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, [i]);

  const back = <Link className="btn ghost sm" to="/revisoes"><ArrowLeft size={15} /> Revisões</Link>;
  if (!single && !subject && r.weekly) return <Navigate to={`/estudo/${r.weekly.id}`} replace />;
  if (r.active.isLoading || !steps) return <Shell title="Revisão" focus actions={<div className="focus-bar">{back}</div>}><div className="spinner" /></Shell>;

  const { plan, notice, subjects } = r.active.data!;
  const subjectName = (id: string | null) => subjects.find((s) => s.id === id)?.name ?? '';
  const n = steps.length, step = steps[i];
  const extra = !!subject && i === n && !looseDone;

  if (!n) {
    return (
      <Shell title="Revisão" focus actions={<div className="focus-bar">{back}</div>}>
        <div className="glass card grid" style={{ gap: 12, maxWidth: 560 }}>
          <strong>Nada para revisar aqui agora.</strong>
          <span className="muted small">Os temas entram nas revisões quando você conclui a sessão de teoria deles.</span>
          <Link className="btn" style={{ justifySelf: 'start' }} to="/revisoes">Voltar às revisões</Link>
        </div>
      </Shell>
    );
  }

  if (extra) {
    return (
      <Shell title="Revisão" focus actions={<div className="focus-bar">{back}</div>}>
        <div ref={top} className="rv-session">
          <LooseStep subjectId={subject === 'todas' ? null : subject} label={subject === 'todas' ? 'Outros erros das matérias' : `Outros erros de ${subjectName(subject)}`}
            planId={plan.id} onNext={() => setLooseDone(true)} />
        </div>
      </Shell>
    );
  }

  if (!step) {
    const sum = [...scores.current.values()].reduce((a, [x, t]) => [a[0] + x, a[1] + t], [0, 0]);
    return (
      <Shell title="Revisão" focus actions={<div className="focus-bar">{back}</div>}>
        <div ref={top} className="glass card rv-end">
          <CheckCircle2 size={34} style={{ color: 'var(--lime)' }} />
          <span className="rc-tag rc-cue">Revisão concluída</span>
          {sum[1] > 0 && <><div className="rc-score">{sum[0]}/{sum[1]}</div><p className="muted" style={{ margin: 0 }}>lembrados de cabeça nos cartões</p></>}
          <p className="muted" style={{ margin: 0 }}>{plural(n, 'tema revisado', 'temas revisados')}. Cada um volta nas sugestões na data que apareceu no fim dos cartões.</p>
          <div className="rc-links">
            <Link className="btn" to="/revisoes">Voltar às revisões</Link>
            <Link className="btn ghost" to="/">Ir para o estudo do dia</Link>
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell title="Revisão" focus actions={<div className="focus-bar">{back}</div>}>
      <div ref={top} className="rv-session">
        <ThemeStep key={step.id} review={step} index={i} total={n} subjectName={subjectName(step.task.subject_id)}
          planId={plan.id}
          onScore={(right, total) => scores.current.set(i, [right, total])} onNext={() => setI(i + 1)} />
      </div>
    </Shell>
  );
}

// Um tema: cartões → questões erradas (se houver) → próximo tema.
function ThemeStep({ review, index, total, subjectName, planId, onScore, onNext }: {
  review: TheoryReview; index: number; total: number; subjectName: string; planId: string;
  onScore: (right: number, total: number) => void; onNext: () => void;
}) {
  const [part, setPart] = useState<Part>('cards');
  const errs = useQuery({
    queryKey: ['theme-errors', review.session_id], enabled: !!review.session_id, staleTime: Infinity, refetchOnWindowFocus: false,
    queryFn: () => themeErrors(review.session_id!),
  });
  const errors = errs.data ?? [];
  const order: Part[] = ['cards', ...(errors.length ? ['errors' as const] : [])];
  const after = order[order.indexOf(part) + 1];
  const endLabel = index + 1 < total ? 'Próximo tema' : 'Ver resultado';
  const next = after
    ? { label: `Questões que você errou (${errors.length})`, onClick: () => setPart(after) }
    : { label: endLabel, onClick: onNext };
  const step = order.indexOf(part);

  return (
    <div className="grid" style={{ gap: 12 }}>
      <div className="glass card weekly-head">
        <div style={{ flex: 1, minWidth: 200 }}>
          <div className="faint small">Tema {index + 1} de {total} · {PART_LABEL[part]}</div>
          <strong>{wholeThemeTitle(review.task.title)}</strong>
          <div className="muted small">{subjectName}</div>
        </div>
        <button className="btn ghost sm" onClick={onNext}><SkipForward size={15} /> {index + 1 < total ? 'Pular tema' : 'Encerrar'}</button>
        <div className="bar" style={{ flexBasis: '100%' }}><span style={{ width: `${((index + (step + 0.5) / order.length) / total) * 100}%`, background: 'var(--lime)' }} /></div>
      </div>
      {part === 'cards' && <ThemeCards review={review} anyTime noExtra={errors.length > 0} onFinish={onScore} next={next} />}
      {part === 'errors' && (
        <>
          <QuestionsPanel source={{ kind: 'list', taskId: review.task_id, planId, questions: errors, review: true }} />
          <button className="btn" style={{ justifySelf: 'start' }} onClick={next.onClick}>{next.label} <ChevronRight size={16} /></button>
        </>
      )}
    </div>
  );
}

// Fim da revisão de uma matéria: os erros que não pertencem a nenhum tema com revisão (simulado, questões avulsas,
// questões da semana). Sem nenhum: segue direto para o resultado.
function LooseStep({ subjectId, label, planId, onNext }: { subjectId: string | null; label: string; planId: string; onNext: () => void }) {
  const errs = useQuery({
    queryKey: ['loose-errors', subjectId ?? 'todas'], staleTime: Infinity, refetchOnWindowFocus: false,
    queryFn: () => looseErrors(subjectId),
  });
  const errors = errs.data ?? [];
  const empty = !errs.isLoading && !errors.length;
  useEffect(() => { if (empty) onNext(); }, [empty, onNext]);
  if (!errors.length) return <div className="glass card"><div className="spinner" /></div>;

  return (
    <div className="grid" style={{ gap: 12 }}>
      <div className="glass card weekly-head">
        <div style={{ flex: 1, minWidth: 200 }}>
          <div className="faint small">Para fechar · questões que você errou</div>
          <strong>{label}</strong>
          <div className="muted small">Erros que não ficam em nenhum tema: simulados, questões avulsas e questões da semana.</div>
        </div>
        <button className="btn ghost sm" onClick={onNext}><SkipForward size={15} /> Encerrar</button>
      </div>
      <QuestionsPanel source={{ kind: 'list', taskId: null, planId, questions: errors, review: true }} />
      <button className="btn" style={{ justifySelf: 'start' }} onClick={onNext}>Ver resultado <ChevronRight size={16} /></button>
    </div>
  );
}
