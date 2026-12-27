import { useQueryClient } from '@tanstack/react-query';
import { ListChecks, RotateCcw, ScrollText } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { splitMarks } from '../../../shared/ai/marks.ts';
import { CLOZE_BLANK, asksRecall, buildReviewDeck, rememberAnswers, suggestVerdict, type CardAnswer, type ReviewCardType, type ReviewMemory, type ReviewSheet, type ReviewVerdict } from '../../../shared/domain/review-cards.ts';
import { rateFromTheme } from '../lib/deck.ts';
import { useActivePlan } from '../lib/plans.ts';
import { loadReviewMemory, reviewSessionTracker, saveReviewMemory } from '../lib/reviewCards.ts';
import { answerTheoryReview, useTaskTheoryReview } from '../lib/theoryReviews.ts';
import { fmtDate } from './ui.tsx';

export const TAGS: Record<ReviewCardType, [string, string]> = {
  recall: ['rc-recall', 'Tente lembrar'], cue: ['rc-cue', 'Gatilho de prova'], mnemo: ['rc-mnemo', 'Mnemônico'], cloze: ['rc-memo', 'Complete'], memo: ['rc-memo', 'Para memorizar'], trap: ['rc-trap', 'Pegadinha'],
};
const VERDICT_LABEL: Record<ReviewVerdict, string> = { lembrei: 'lembrou bem', parcial: 'lembrou em parte', esqueci: 'precisa rever' };

export const Marked = ({ text }: { text: string }) => <>{splitMarks(text).map((p, i) => (p.bold ? <b key={i}>{p.text}</b> : <span key={i}>{p.text}</span>))}</>;
// Frase com lacuna: o espaço em branco aparece como um traço destacado.
export const Blanked = ({ text }: { text: string }) => <>{text.split(CLOZE_BLANK).map((t, i) => <span key={i}>{i > 0 && <span className="rc-blank" aria-label="lacuna" />}{t}</span>)}</>;

// Revisão curta em cartões: um por vez, com a resposta escondida nos de recordação; nos de certo ou errado o estudante
// toca a resposta e o app corrige. No fim, o resultado da revisão de teoria sai do placar (80% = bem, 50% = em parte) e é
// registrado sozinho: a agenda segue o que ele lembrou, não um clique. Cada resposta também conta na agenda do cartão no
// baralho do dia (Não lembrei = Errei, Já sei = Bom).
// `next`: na revisão da semana, o passo seguinte (erros do tema ou próximo tema), no lugar das questões do tema.
// `anyTime`: revisão livre (tela Revisões); registra a revisão do tema mesmo antes da data ou já encerrado.
// `onFinish`: lembrados de cabeça e total, ao terminar o baralho (para o placar da sessão).
export function ReviewCards({ taskId, title, sheet, onShowSheet, onGoQuestions, next, anyTime, onFinish }: {
  taskId: string; title: string; sheet: ReviewSheet; onShowSheet: () => void; onGoQuestions?: () => void; next?: { label: string; onClick: () => void };
  anyTime?: boolean; onFinish?: (right: number, total: number) => void;
}) {
  const qc = useQueryClient();
  const due = useTaskTheoryReview(taskId, anyTime);
  const plan = useActivePlan().data;
  const examDate = plan && !plan.openEnded ? plan.notice.exam_date : null;
  const cardAt = useRef(Date.now());
  // Memória do banco (o que já sabe, o que não lembrou, o que já leu). O baralho é montado ao carregar e ao recomeçar;
  // gravar a memória no fim não troca os cartões na tela.
  const memory = useRef<ReviewMemory | null>(null);
  const [seed, setSeed] = useState(0);
  useEffect(() => {
    let off = false;
    memory.current = null; setSeed(0);
    void loadReviewMemory(taskId).then((m) => { if (!off) { memory.current = m; setSeed((x) => x + 1); } });
    return () => { off = true; };
  }, [taskId]);
  const deck = useMemo(() => (seed && memory.current ? buildReviewDeck(sheet, memory.current) : null), [sheet, seed]);
  const track = useRef(reviewSessionTracker(taskId));
  const [idx, setIdx] = useState(0);
  const [shown, setShown] = useState(false);
  const [answers, setAnswers] = useState<Record<string, CardAnswer>>({});
  const [picked, setPicked] = useState<'Certo' | 'Errado' | null>(null);
  const [saved, setSaved] = useState<{ next: string | null; verdict: ReviewVerdict } | null>(null);
  const registered = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const started = useRef(Date.now());

  const cards = deck?.cards ?? [], done = idx >= cards.length, c = cards[idx];
  const asks = cards.filter((x) => asksRecall(x.type));
  const right = asks.filter((x) => answers[x.id] === 'know').length;
  const suggested = suggestVerdict(right, asks.length);

  function answer(a: CardAnswer) {
    if (!c) return;
    const next = { ...answers, [c.id]: a };
    setAnswers(next); setShown(false); setPicked(null); setIdx(idx + 1);
    if (a !== 'read') void rateFromTheme(taskId, c, a === 'know', examDate, Date.now() - cardAt.current);
    cardAt.current = Date.now();
    const finished = idx + 1 >= cards.length, vals = asks.map((x) => next[x.id]);
    track.current({
      cards: cards.length, recallCards: asks.length, answered: Object.keys(next).length, remembered: vals.filter((v) => v === 'know').length,
      missed: vals.filter((v) => v === 'again').length, durationS: (Date.now() - started.current) / 1000, completed: finished,
    });
    if (finished) onFinish?.(asks.filter((x) => next[x.id] === 'know').length, asks.length);
    if (finished && memory.current) {
      memory.current = rememberAnswers(memory.current, next, deck!.restarted);
      void saveReviewMemory(taskId, memory.current).catch(() => {});
    }
  }
  function back() {
    if (idx === 0) return;
    const prev = cards[idx - 1]!, next = { ...answers }; delete next[prev.id];
    setAnswers(next); setShown(false); setPicked(null); setIdx(idx - 1);
  }
  function pick(v: 'Certo' | 'Errado') { if (c?.answer && !shown) { setPicked(v); setShown(true); } }
  function restart() {
    setSeed((x) => x + 1); track.current = reviewSessionTracker(taskId); setIdx(0); setShown(false); setPicked(null); setAnswers({}); setError(''); started.current = Date.now();
  }
  // Uma vez por abertura: "Revisar de novo" não conta outra revisão.
  async function register() {
    if (!due.data || registered.current) return;
    registered.current = true;
    setBusy(true); setError('');
    try {
      setSaved({ next: await answerTheoryReview(due.data.id, suggested), verdict: suggested });
      await qc.invalidateQueries({ queryKey: ['theory-reviews'] });
      void qc.invalidateQueries({ queryKey: ['deck'] });
    } catch (e) { registered.current = false; setError((e as Error).message); } finally { setBusy(false); }
  }
  useEffect(() => { if (done && cards.length && due.data && !registered.current) void register(); });

  // Teclado: espaço revela ou passa; → já sei / próximo; ← não lembrei (com a resposta aberta) ou volta.
  const keyRef = useRef<(k: string) => boolean>(() => false);
  keyRef.current = (k) => {
    if (!c) return false;
    const ask = asksRecall(c.type);
    if (c.answer && !shown) {
      if (k === 'c' || k === 'C') { pick('Certo'); return true; }
      if (k === 'e' || k === 'E') { pick('Errado'); return true; }
      if (k === 'ArrowLeft') { back(); return true; }
      return false;
    }
    if (c.answer && shown && (k === ' ' || k === 'Enter' || k === 'ArrowRight')) { answer(picked === c.answer ? 'know' : 'again'); return true; }
    if (k === ' ' || k === 'Enter') { if (ask && !shown) setShown(true); else if (!ask) answer('read'); else return false; return true; }
    if (k === 'ArrowRight') { if (ask && shown) answer('know'); else if (!ask) answer('read'); else setShown(true); return true; }
    if (k === 'ArrowLeft') { if (ask && shown) answer('again'); else back(); return true; }
    return false;
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.altKey || e.ctrlKey || e.metaKey || t.closest('input, textarea, select, [contenteditable="true"], .dict')) return;
      if (t.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
      if (keyRef.current(e.key)) e.preventDefault();
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, []);
  // Deslizar no celular: direita = já sei / próximo, esquerda = não lembrei / volta.
  const x0 = useRef<number | null>(null);
  const swipe = {
    onPointerDown: (e: React.PointerEvent) => { if (e.pointerType !== 'mouse') x0.current = e.clientX; },
    onPointerUp: (e: React.PointerEvent) => {
      if (x0.current == null) return;
      const dx = e.clientX - x0.current; x0.current = null;
      if (Math.abs(dx) >= 60) keyRef.current(dx > 0 ? 'ArrowRight' : 'ArrowLeft');
    },
  };

  if (!deck) return <div className="glass card" style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span className="spinner" /> Preparando os cartões…</div>;
  if (!cards.length) return null;
  const minutes = Math.max(1, Math.round((Date.now() - started.current) / 60000));
  const estimate = Math.max(1, Math.round(cards.length * 12 / 60));

  return (
    <div className="glass rc">
      <div className="rc-top">
        <div className="rc-row">
          <strong>{title}</strong>
          <button className="link-btn rc-sheet" onClick={onShowSheet}><ScrollText size={14} /> Ver folha completa</button>
        </div>
        <div className="rc-prog" aria-hidden="true">
          {cards.map((x, i) => <i key={x.id} className={answers[x.id] === 'again' ? 'miss' : answers[x.id] ? 'done' : i === idx ? 'cur' : ''} />)}
        </div>
        <div className="rc-row muted small">{done ? 'Concluída' : `${idx + 1} de ${cards.length} · ~${estimate} min`}{deck.restarted && !done && ' · você já sabia tudo; revisão completa de novo'}</div>
      </div>

      {!done && c && (
        <div className="rc-stage" {...swipe}>
          <div key={c.id} className="rc-card" aria-live="polite">
            {c.label ? <span className={`fc-chip ${c.tone ?? 'dark'} rc-chip`}>{c.label}</span> : <span className={'rc-tag ' + TAGS[c.type][0]}>{TAGS[c.type][1]}</span>}
            {c.type === 'mnemo' ? <>
              <p className="rc-big"><Marked text={c.front || 'O que esta sigla resume?'} /></p>
              <div className="rc-mn">{c.mnemonic}</div>
            </> : c.type === 'cloze' ? <p className="rc-big"><Blanked text={c.front} /></p>
              : asksRecall(c.type) ? <p className="rc-big"><Marked text={c.front} /></p>
              : <p className={c.type === 'trap' ? 'rc-trap-text' : 'rc-memo-text'}><Marked text={c.front} /></p>}
            {c.answer && shown && <div className={'rc-tf-result ' + (picked === c.answer ? 'ok' : 'bad')}>{picked === c.answer ? 'Você acertou' : `Você marcou ${picked}`}</div>}
            {c.answer && !shown ? null : asksRecall(c.type) && (shown
              ? <div className="rc-answer"><Marked text={c.back ?? ''} /></div>
              : <button className="rc-reveal" onClick={() => setShown(true)}>{c.type === 'mnemo' ? 'Tente decifrar cada letra.' : c.type === 'cloze' ? 'Complete de cabeça.' : 'Responda de cabeça.'} Toque para ver.</button>)}
          </div>
          {c.answer && !shown ? <>
              <div className="rc-actions"><button className="btn rc-tf" onClick={() => pick('Certo')}>Certo</button><button className="btn rc-tf" onClick={() => pick('Errado')}>Errado</button></div>
              <div className="rc-hint">C = certo · E = errado{idx > 0 ? ' · ← volta' : ''}</div>
            </> : c.answer ? <>
              <div className="rc-actions one"><button className="btn" onClick={() => answer(picked === c.answer ? 'know' : 'again')}>Próximo</button></div>
              <div className="rc-hint">→ próximo</div>
            </> : asksRecall(c.type) && !shown ? <div className="rc-hint">Espaço ou toque para revelar{idx > 0 ? ' · ← volta' : ''}</div>
            : asksRecall(c.type) ? <>
              <div className="rc-actions"><button className="btn rc-again" onClick={() => answer('again')}>Não lembrei</button><button className="btn rc-know" onClick={() => answer('know')}>Já sei</button></div>
              <div className="rc-hint">← não lembrei · → já sei</div>
            </> : <>
              <div className="rc-actions one"><button className="btn" onClick={() => answer('read')}>Próximo</button></div>
              <div className="rc-hint">→ próximo{idx > 0 ? ' · ← volta' : ''}</div>
            </>}
        </div>
      )}

      {done && (
        <div className="rc-stage">
          <div className="rc-card rc-end">
            <span className="rc-tag rc-cue">Revisão concluída</span>
            {asks.length ? <><div className="rc-score">{right}/{asks.length}</div><p className="muted">lembrados de cabeça · {minutes} min</p></> : <p className="muted">Leitura concluída · {minutes} min</p>}
            {asks.some((x) => answers[x.id] === 'again') && <>
              <p className="small muted" style={{ margin: 0 }}>Vão aparecer primeiro na próxima vez:</p>
              <ul className="rc-miss">{asks.filter((x) => answers[x.id] === 'again').map((x) => <li key={x.id}><Marked text={x.type === 'mnemo' ? `${x.mnemonic}: ${x.back ?? ''}` : x.back ?? ''} /></li>)}</ul>
            </>}
            {due.data && !saved && busy && <p className="muted small" style={{ margin: 0 }}><span className="spinner" /> Registrando a revisão…</p>}
            {error && <p className="error" style={{ margin: 0 }}>{error} <button className="link-btn" onClick={register}>Tentar de novo</button></p>}
            {saved && <p className="rc-saved"><RotateCcw size={15} /> Você {VERDICT_LABEL[saved.verdict]}. {saved.next ? `Este tema volta em ${fmtDate(saved.next)}.` : 'Não há mais revisão dele antes da prova.'}</p>}
            {asks.some((x) => answers[x.id] === 'again') && <p className="faint small" style={{ margin: 0 }}>Os que você não lembrou voltam logo no Baralho do dia.</p>}
            <div className="rc-links">
              {next ? <button className="btn" disabled={!!due.data && !saved} title={due.data && !saved ? 'Registre a revisão primeiro' : undefined} onClick={next.onClick}>{next.label}</button>
                : onGoQuestions && <button className="btn" onClick={onGoQuestions}><ListChecks size={16} /> Fazer questões do tema</button>}
              <button className="link-btn" onClick={restart}>Revisar de novo</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
