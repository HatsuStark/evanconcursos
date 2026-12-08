import { ArrowLeft, CheckCircle2, SkipForward } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { wholeThemeTitle } from '../../../shared/domain/parts.ts';
import { trainingQueue } from '../../../shared/domain/theory-reviews.ts';
import { Shell } from '../components/Shell.tsx';
import { ThemeCards } from '../components/WeeklySession.tsx';
import { useReviewToday } from '../lib/reviewToday.ts';
import type { TheoryReview } from '../lib/theoryReviews.ts';

interface Step { review: TheoryReview; practice: boolean }
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// Sessão contínua da tela Revisões, em modo foco: um tema depois do outro (cartões e exercício do tema) e o placar no fim.
// Sem parâmetro: a revisão de hoje (as regras de dailyReviews). ?treino=<matéria|todas>: treino livre, os temas mais fracos
// primeiro, sem mexer na agenda. ?tema=<id da revisão>: um tema só (vale como revisão se estiver vencido; senão, treino).
// A fila é montada uma vez, ao abrir: registrar uma revisão não a embaralha no meio.
export function ReviewSessionPage() {
  const [params] = useSearchParams();
  const r = useReviewToday();
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [i, setI] = useState(0);
  const scores = useRef(new Map<number, [number, number]>());
  const top = useRef<HTMLDivElement>(null);
  const training = params.get('treino'), single = params.get('tema');
  const rows = r.reviews.data;

  useEffect(() => {
    if (steps || !rows || !r.active.data) return; // sem o plano, a revisão semanal ainda não é conhecida
    if (single) {
      const one = rows.find((x) => x.id === single);
      setSteps(one ? [{ review: one, practice: !(one.status === 'pending' && one.due_on <= r.today) }] : []);
    } else if (training) {
      const mine = training === 'todas' ? rows : rows.filter((x) => x.task.subject_id === training);
      setSteps(trainingQueue(mine, r.today).map((review) => ({ review, practice: true })));
    } else setSteps(r.themes.map((review) => ({ review, practice: false })));
  }, [rows, steps, single, training, r.today, r.themes, r.active.data]);
  useEffect(() => { top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, [i]);

  const back = <Link className="btn ghost sm" to="/revisoes"><ArrowLeft size={15} /> Revisões</Link>;
  if (!single && !training && r.weekly) return <Navigate to={`/estudo/${r.weekly.id}`} replace />;
  if (r.active.isLoading || !steps) return <Shell title="Revisão" focus actions={<div className="focus-bar">{back}</div>}><div className="spinner" /></Shell>;

  const subjectName = (id: string | null) => r.active.data?.subjects.find((s) => s.id === id)?.name ?? '';
  const isTraining = steps.length > 0 && steps.every((s) => s.practice);
  const n = steps.length, step = steps[i];
  const label = isTraining ? 'Treino livre' : 'Revisão de hoje';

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

  if (!step) {
    const sum = [...scores.current.values()].reduce((a, [x, t]) => [a[0] + x, a[1] + t], [0, 0]);
    return (
      <Shell title="Revisão" focus actions={<div className="focus-bar">{back}</div>}>
        <div ref={top} className="glass card rv-end">
          <CheckCircle2 size={34} style={{ color: 'var(--lime)' }} />
          <span className="rc-tag rc-cue">{isTraining ? 'Treino concluído' : 'Revisão de hoje concluída'}</span>
          {sum[1] > 0 && <><div className="rc-score">{sum[0]}/{sum[1]}</div><p className="muted" style={{ margin: 0 }}>lembrados de cabeça</p></>}
          <p className="muted" style={{ margin: 0 }}>{plural(n, 'tema', 'temas')}{isTraining ? ' treinados. A agenda das revisões não mudou.' : ' revisados. Cada um volta na data que apareceu no fim dos cartões.'}</p>
          <div className="rc-links">
            <Link className="btn" to="/revisoes">Voltar às revisões</Link>
            {!isTraining && <Link className="btn ghost" to="/">Ir para o estudo do dia</Link>}
          </div>
        </div>
      </Shell>
    );
  }

  const nextLabel = i + 1 < n ? 'Próximo tema' : 'Ver resultado';
  return (
    <Shell title="Revisão" focus actions={<div className="focus-bar">{back}<span className="focus-spacer" /><span className="faint small">{label}</span></div>}>
      <div ref={top} className="grid rv-session" style={{ gap: 12 }}>
        <div className="glass card weekly-head">
          <div style={{ flex: 1, minWidth: 200 }}>
            <div className="faint small">Tema {i + 1} de {n}{step.practice && !isTraining ? ' · treino' : ''}</div>
            <strong>{wholeThemeTitle(step.review.task.title)}</strong>
            <div className="muted small">{[subjectName(step.review.task.subject_id), step.review.status === 'done' ? 'revisões concluídas' : `revisão ${step.review.stage} de 3`].filter(Boolean).join(' · ')}</div>
          </div>
          {i + 1 < n && <button className="btn ghost sm" onClick={() => setI(i + 1)}><SkipForward size={15} /> Pular tema</button>}
          <div className="bar" style={{ flexBasis: '100%' }}><span style={{ width: `${((i + 0.5) / n) * 100}%`, background: 'var(--lime)' }} /></div>
        </div>
        <ThemeCards key={step.review.id} review={step.review} practice={step.practice}
          onFinish={(right, total) => scores.current.set(i, [right, total])} next={{ label: nextLabel, onClick: () => setI(i + 1) }} />
      </div>
    </Shell>
  );
}
