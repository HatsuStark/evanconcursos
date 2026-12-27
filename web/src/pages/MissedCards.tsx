import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { missedMinutes, type MissedCardRow } from '../../../shared/domain/missed-cards.ts';
import { asksRecall } from '../../../shared/domain/review-cards.ts';
import { Blanked, Marked, TAGS } from '../components/ReviewCards.tsx';
import { Shell } from '../components/Shell.tsx';
import { answerMissed, useMissedDeck } from '../lib/missedCards.ts';
import { useActivePlan } from '../lib/plans.ts';

// Cartões que errei: os cartões marcados "Não lembrei" em qualquer revisão, de todos os temas, voltam em 1, 3 e 7 dias.
// Baralho curto do dia. O de certo ou errado se responde tocando; os outros, lembrar de cabeça e ver a resposta.
export function MissedCardsPage() {
  const qc = useQueryClient();
  const active = useActivePlan();
  const deck = useMissedDeck(active.data?.plan.id);
  // Foto do baralho ao abrir: responder não troca os cartões na tela.
  const [cards, setCards] = useState<MissedCardRow[] | null>(null);
  useEffect(() => { if (deck.data && !cards) setCards(deck.data); }, [deck.data, cards]);
  const [i, setI] = useState(0);
  const [shown, setShown] = useState(false);
  const [picked, setPicked] = useState<'Certo' | 'Errado' | null>(null);
  const [right, setRight] = useState(0);
  const [error, setError] = useState('');
  const back = <Link className="btn ghost sm" to="/revisoes"><ArrowLeft size={15} /> Revisões</Link>;
  const shell = (body: React.ReactNode) => <Shell title="Cartões que errei" focus actions={<div className="focus-bar">{back}</div>}>{body}</Shell>;

  if (deck.isError) return shell(<p className="error">{(deck.error as Error).message}</p>);
  if (!cards) return shell(<div className="spinner" />);
  if (!cards.length) return shell(
    <div className="glass card grid" style={{ gap: 12, maxWidth: 560 }}>
      <strong>Nenhum cartão para hoje.</strong>
      <span className="muted small">Quando você marca "Não lembrei" numa revisão, o cartão volta aqui no dia seguinte, depois em 3 e em 7 dias.</span>
      <Link className="btn" style={{ justifySelf: 'start' }} to="/revisoes">Voltar às revisões</Link>
    </div>,
  );

  const row = cards[i], c = row?.card;
  async function answer(remembered: boolean) {
    if (!row) return;
    setError('');
    try { await answerMissed(row, remembered); } catch (e) { setError((e as Error).message); return; }
    if (remembered) setRight((x) => x + 1);
    setShown(false); setPicked(null); setI(i + 1);
    if (i + 1 >= cards!.length) void qc.invalidateQueries({ queryKey: ['missed-cards'] });
  }

  if (!row || !c) return shell(
    <div className="glass rc"><div className="rc-stage"><div className="rc-card rc-end">
      <CheckCircle2 size={28} style={{ color: 'var(--lime)' }} />
      <div className="rc-score">{right}/{cards.length}</div>
      <p className="muted">lembrados hoje. Os que você lembrou voltam mais espaçados; os outros, amanhã.</p>
      <div className="rc-links"><Link className="btn" to="/revisoes">Voltar às revisões</Link></div>
    </div></div></div>,
  );

  const tf = !!c.answer;
  return shell(
    <div className="glass rc" style={{ maxWidth: 720 }}>
      <div className="rc-top">
        <div className="rc-row"><strong>{c.theme}</strong></div>
        <div className="rc-prog" aria-hidden="true">{cards.map((x, k) => <i key={x.task_id + x.card_id} className={k < i ? 'done' : k === i ? 'cur' : ''} />)}</div>
        <div className="rc-row muted small">{i + 1} de {cards.length} · ~{missedMinutes(cards.length)} min</div>
      </div>
      <div className="rc-stage">
        <div key={row.task_id + row.card_id} className="rc-card" aria-live="polite">
          {c.label ? <span className={`fc-chip ${c.tone ?? 'dark'} rc-chip`}>{c.label}</span> : <span className={'rc-tag ' + TAGS[c.type][0]}>{TAGS[c.type][1]}</span>}
          {c.type === 'mnemo' ? <><p className="rc-big"><Marked text={c.front || 'O que esta sigla resume?'} /></p><div className="rc-mn">{c.mnemonic}</div></>
            : c.type === 'cloze' ? <p className="rc-big"><Blanked text={c.front} /></p>
            : <p className="rc-big"><Marked text={c.front} /></p>}
          {tf && shown && <div className={'rc-tf-result ' + (picked === c.answer ? 'ok' : 'bad')}>{picked === c.answer ? 'Você acertou' : `Você marcou ${picked}`}</div>}
          {shown ? <div className="rc-answer"><Marked text={c.back ?? ''} /></div>
            : !tf && asksRecall(c.type) && <button className="rc-reveal" onClick={() => setShown(true)}>Responda de cabeça. Toque para ver.</button>}
        </div>
        {tf && !shown ? <div className="rc-actions">
            <button className="btn rc-tf" onClick={() => { setPicked('Certo'); setShown(true); }}>Certo</button>
            <button className="btn rc-tf" onClick={() => { setPicked('Errado'); setShown(true); }}>Errado</button>
          </div>
          : tf ? <div className="rc-actions one"><button className="btn" onClick={() => answer(picked === c.answer)}>Próximo</button></div>
          : shown ? <div className="rc-actions"><button className="btn rc-again" onClick={() => answer(false)}>Não lembrei</button><button className="btn rc-know" onClick={() => answer(true)}>Já sei</button></div>
          : null}
        {error && <p className="error" style={{ margin: 0 }}>{error}</p>}
      </div>
    </div>,
  );
}
