import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { GRADES, REQUEUE_MS, Rating, deckMinutes, previews, scheduler, type DeckGrade } from '../../../shared/domain/deck.ts';
import { wholeThemeTitle } from '../../../shared/domain/parts.ts';
import { asksRecall } from '../../../shared/domain/review-cards.ts';
import { Blanked, Marked, TAGS } from '../components/ReviewCards.tsx';
import { Shell } from '../components/Shell.tsx';
import { rateDeck, useDeck, type DeckItem } from '../lib/deck.ts';
import { useActivePlan } from '../lib/plans.ts';

// Baralho do dia, estilo Anki: os cartões que venceram hoje, de todos os temas, e alguns novos, até ~10 min. Em cada
// cartão, lembrar de cabeça, ver a resposta e dizer como foi: Errei, Difícil, Bom ou Fácil (embaixo, quando ele volta).
// No de certo ou errado, toca a resposta: errou é "Errei"; acertou, escolhe entre Difícil, Bom e Fácil. O que volta em
// poucos minutos (aprendendo) aparece de novo no fim da mesma sessão.
export function DeckPage() {
  const qc = useQueryClient();
  const active = useActivePlan();
  const deck = useDeck(active.data?.plan.id);
  const examDate = active.data && !active.data.openEnded ? active.data.notice.exam_date : null;
  const [queue, setQueue] = useState<DeckItem[] | null>(null);
  const [initial, setInitial] = useState(0);
  useEffect(() => { if (deck.data && !queue) { setQueue(deck.data); setInitial(deck.data.length); } }, [deck.data, queue]);
  const [i, setI] = useState(0);
  const [shown, setShown] = useState(false);
  const [picked, setPicked] = useState<'Certo' | 'Errado' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [tally, setTally] = useState({ done: 0, again: 0 });
  const started = useRef(Date.now()), shownAt = useRef(Date.now());
  const item = queue?.[i], c = item?.card;
  const f = useMemo(() => scheduler(examDate, new Date()), [examDate]);
  const labels = useMemo(() => (item && shown ? previews(f, item, new Date()) : null), [f, item, shown]);
  useEffect(() => { shownAt.current = Date.now(); }, [i]);

  async function grade(g: DeckGrade) {
    if (!item || busy) return;
    setBusy(true); setError('');
    try {
      const next = await rateDeck(item, g, examDate, Date.now() - shownAt.current);
      const again = Date.parse(next.due) - Date.now() <= REQUEUE_MS;
      setQueue((q) => (again ? [...q!, { ...item, ...next }] : q));
      setTally((t) => ({ done: t.done + 1, again: t.again + (g === Rating.Again ? 1 : 0) }));
      setShown(false); setPicked(null); setI((x) => x + 1);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const pick = (v: 'Certo' | 'Errado') => { if (c?.answer && !shown) { setPicked(v); setShown(true); } };
  const tfWrong = !!c?.answer && shown && picked !== c.answer;

  // Teclado como no Anki: espaço mostra a resposta; 1 a 4 respondem. No certo ou errado, C e E.
  const keyRef = useRef<(k: string) => boolean>(() => false);
  keyRef.current = (k) => {
    if (!c) return false;
    if (c.answer && !shown) { if (/^[cC]$/.test(k)) pick('Certo'); else if (/^[eE]$/.test(k)) pick('Errado'); else return false; return true; }
    if (!shown) { if (k === ' ' || k === 'Enter') { setShown(true); return true; } return false; }
    if (tfWrong) { if (k === ' ' || k === 'Enter' || k === '1') { void grade(Rating.Again); return true; } return false; }
    const g = GRADES.find((x) => x.key === k) ?? (k === ' ' || k === 'Enter' ? GRADES[2] : undefined);
    if (!g || (c.answer && g.grade === Rating.Again)) return false;
    void grade(g.grade);
    return true;
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.altKey || e.ctrlKey || e.metaKey || t.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (t.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
      if (keyRef.current(e.key)) e.preventDefault();
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, []);
  useEffect(() => { if (queue && i >= queue.length && queue.length) void qc.invalidateQueries({ queryKey: ['deck'] }); }, [queue, i, qc]);

  const back = <Link className="btn ghost sm" to="/revisoes"><ArrowLeft size={15} /> Revisões</Link>;
  const shell = (body: React.ReactNode) => <Shell title="Baralho do dia" focus actions={<div className="focus-bar">{back}</div>}>{body}</Shell>;
  if (deck.isError) return shell(<p className="error">{(deck.error as Error).message}</p>);
  if (!queue) return shell(<div className="spinner" />);
  if (!queue.length) return shell(
    <div className="glass card grid" style={{ gap: 12, maxWidth: 560 }}>
      <strong>Nada para hoje no baralho.</strong>
      <span className="muted small">Os cartões entram aqui depois que você estuda um tema, e cada um volta quando você está perto de esquecer.</span>
      <Link className="btn" style={{ justifySelf: 'start' }} to="/revisoes">Voltar às revisões</Link>
    </div>,
  );
  if (!item || !c) {
    const minutes = Math.max(1, Math.round((Date.now() - started.current) / 60000));
    return shell(
      <div className="glass rc" style={{ maxWidth: 720 }}><div className="rc-stage"><div className="rc-card rc-end">
        <CheckCircle2 size={28} style={{ color: 'var(--lime)' }} />
        <div className="rc-score">{initial} cartões</div>
        <p className="muted">{minutes} min · {tally.done - tally.again} de {tally.done} respostas lembradas. Cada cartão já tem a sua próxima data.</p>
        <div className="rc-links"><Link className="btn" to="/revisoes">Voltar às revisões</Link></div>
      </div></div></div>,
    );
  }

  const doneShare = Math.min(1, tally.done / Math.max(1, queue.length));
  return shell(
    <div className="glass rc" style={{ maxWidth: 720 }}>
      <div className="rc-top">
        <div className="rc-row"><strong>{wholeThemeTitle(item.task.title)}</strong>{item.state === 0 && <span className="badge">novo</span>}</div>
        <div className="bar"><span style={{ width: `${doneShare * 100}%`, background: 'var(--lime)' }} /></div>
        <div className="rc-row muted small">{Math.max(0, queue.length - i)} para hoje · ~{deckMinutes(Math.max(1, queue.length - i))} min</div>
      </div>
      <div className="rc-stage">
        <div key={`${item.task_id}:${item.card_id}:${i}`} className="rc-card" aria-live="polite">
          {c.label ? <span className={`fc-chip ${c.tone ?? 'dark'} rc-chip`}>{c.label}</span> : <span className={'rc-tag ' + TAGS[c.type][0]}>{TAGS[c.type][1]}</span>}
          {c.type === 'mnemo' ? <><p className="rc-big"><Marked text={c.front || 'O que esta sigla resume?'} /></p><div className="rc-mn">{c.mnemonic}</div></>
            : c.type === 'cloze' ? <p className="rc-big"><Blanked text={c.front} /></p>
            : <p className="rc-big"><Marked text={c.front} /></p>}
          {c.answer && shown && <div className={'rc-tf-result ' + (tfWrong ? 'bad' : 'ok')}>{tfWrong ? `Você marcou ${picked}` : 'Você acertou'}</div>}
          {shown ? <div className="rc-answer"><Marked text={c.back ?? ''} /></div>
            : !c.answer && asksRecall(c.type) && <button className="rc-reveal" onClick={() => setShown(true)}>{c.type === 'cloze' ? 'Complete de cabeça.' : 'Responda de cabeça.'} Toque para ver.</button>}
        </div>
        {c.answer && !shown ? <>
          <div className="rc-actions"><button className="btn rc-tf" onClick={() => pick('Certo')}>Certo</button><button className="btn rc-tf" onClick={() => pick('Errado')}>Errado</button></div>
          <div className="rc-hint">C = certo · E = errado</div>
        </> : !shown ? <div className="rc-hint">Espaço ou toque para ver a resposta</div>
          : tfWrong ? <>
            <div className="rc-actions one"><button className="btn rc-again" disabled={busy} onClick={() => grade(Rating.Again)}>Próximo <small className="dk-when">{labels?.[Rating.Again]}</small></button></div>
            <div className="rc-hint">Errou: volta em {labels?.[Rating.Again]}</div>
          </> : <>
            <div className="dk-grades">
              {GRADES.filter((g) => !c.answer || g.grade !== Rating.Again).map((g) => (
                <button key={g.grade} className={'btn dk-grade dk-' + g.grade} disabled={busy} onClick={() => grade(g.grade)}>
                  {g.label}<small className="dk-when">{labels?.[g.grade]}</small>
                </button>
              ))}
            </div>
            <div className="rc-hint">{c.answer ? '2 difícil · 3 bom · 4 fácil' : '1 errei · 2 difícil · 3 bom · 4 fácil'}</div>
          </>}
        {error && <p className="error" style={{ margin: 0 }}>{error}</p>}
      </div>
    </div>,
  );
}
