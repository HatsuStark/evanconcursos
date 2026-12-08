import { useQueryClient } from '@tanstack/react-query';
import { Brain, ChevronDown, GalleryHorizontal, Network, RotateCcw, Sparkles, Zap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { wholeThemeTitle } from '../../../shared/domain/parts.ts';
import type { SubjectRow } from '../lib/plans.ts';
import { createMnemonics, prepareLibrary, useLibrary, type LibMnemonic, type LibTheme } from '../lib/library.ts';
import { MindMap } from './MindMap.tsx';

const PREPARE_POLL_MS = 3 * 60_000, DECK_MAX = 20;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Acervo: mapas mentais, mnemônicos e gatilhos de prova de todos os temas já estudados, por matéria. Vem das revisões
// curtas (sem custo novo); as que faltam são preparadas ao abrir (até 3 por vez). Cada tema pode ganhar mnemônicos a mais,
// criados uma vez e compartilhados. "Estudar em cartões" passa tudo da seleção, um por vez, só por toque.
export function ReviewLibrary({ planId, subjects }: { planId: string; subjects: SubjectRow[] }) {
  const [preparing, setPreparing] = useState(false);
  const lib = useLibrary(planId, preparing);
  const [subject, setSubject] = useState('todas');
  const [search, setSearch] = useState('');
  const [deck, setDeck] = useState(false);
  const asked = useRef(false);
  const themes = lib.data ?? [];
  const missing = themes.filter((t) => !t.guideId);

  useEffect(() => {
    if (asked.current || !lib.data || !missing.length) return;
    asked.current = true;
    void prepareLibrary(missing.slice(0, 3).map((t) => t.taskId));
    setPreparing(true);
  }, [lib.data, missing]);
  useEffect(() => {
    if (!preparing) return;
    const stop = setTimeout(() => setPreparing(false), PREPARE_POLL_MS);
    return () => clearTimeout(stop);
  }, [preparing]);
  useEffect(() => { if (preparing && lib.data && !missing.length) setPreparing(false); }, [preparing, lib.data, missing.length]);

  const shown = useMemo(() => themes.filter((t) => t.guideId && (subject === 'todas' || t.subjectId === subject)
    && (!search.trim() || norm(`${t.title} ${t.mnemonicos.map((m) => `${m.mnemonico} ${m.alvo}`).join(' ')}`).includes(norm(search.trim())))), [themes, subject, search]);

  if (lib.isLoading) return <div className="glass card" style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span className="spinner" /> Montando o acervo dos temas estudados…</div>;
  if (lib.isError) return <p className="error">{(lib.error as Error).message}</p>;
  if (!themes.length) return <div className="glass card muted">O acervo começa quando você conclui a primeira sessão de teoria: o mapa mental, os mnemônicos e os gatilhos de prova de cada tema ficam aqui.</div>;
  if (deck) return <LibraryDeck themes={shown} onClose={() => setDeck(false)} />;

  const count = (f: (t: LibTheme) => number) => shown.reduce((a, t) => a + f(t), 0);
  const nMaps = count((t) => (t.esquema.length ? 1 : 0)), nMn = count((t) => t.mnemonicos.length + (t.extra?.length ?? 0)), nCues = count((t) => t.gatilhos.length);
  const withSubjects = subjects.map((s, index) => ({ s, index, list: shown.filter((t) => t.subjectId === s.id) })).filter((x) => x.list.length);

  return (
    <div className="grid" style={{ gap: 14 }}>
      <div className="glass card grid" style={{ gap: 12 }}>
        <div className="lib-stats">
          <span><Network size={16} style={{ color: 'var(--cyan)' }} /> {plural(nMaps, 'mapa mental', 'mapas mentais')}</span>
          <span><Brain size={16} style={{ color: 'var(--violet)' }} /> {plural(nMn, 'mnemônico', 'mnemônicos')}</span>
          <span><Zap size={16} style={{ color: 'var(--orange)' }} /> {plural(nCues, 'gatilho de prova', 'gatilhos de prova')}</span>
          <span className="focus-spacer" />
          <button className="btn sm" disabled={!shown.length} onClick={() => setDeck(true)}><GalleryHorizontal size={15} /> Estudar em cartões</button>
        </div>
        <div className="lib-filters">
          <button className={'chip-btn' + (subject === 'todas' ? ' on' : '')} onClick={() => setSubject('todas')}>Todas</button>
          {subjects.filter((s) => themes.some((t) => t.subjectId === s.id)).map((s) => (
            <button key={s.id} className={'chip-btn' + (subject === s.id ? ' on' : '')} onClick={() => setSubject(s.id)}>{s.name}</button>
          ))}
          <input className="input lib-search" type="search" placeholder="Buscar tema ou sigla" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Buscar no acervo" />
        </div>
        {!!missing.length && <p className="faint small" style={{ margin: 0 }}>{preparing ? <><span className="spinner" /> </> : null}{plural(missing.length, 'tema ainda sem material', 'temas ainda sem material')}{preparing ? ': preparando, aparecem aqui em instantes.' : '. Abra o acervo de novo mais tarde para preparar os próximos.'}</p>}
      </div>

      {!shown.length && <div className="glass card muted">Nada encontrado com esse filtro.</div>}
      {withSubjects.map(({ s, list }) => (
        <section key={s.id} className="grid" style={{ gap: 10 }}>
          <div className="section-title" style={{ margin: '14px 0 2px' }}><h2>{s.name}</h2><span className="badge cyan">{plural(list.length, 'tema', 'temas')}</span></div>
          {list.map((t) => <LibThemeCard key={t.taskId} theme={t} planId={planId} />)}
        </section>
      ))}
    </div>
  );
}

function Mnemonic({ m, fresh }: { m: LibMnemonic; fresh?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <button className="lib-mn" onClick={() => setOpen(!open)} aria-expanded={open}>
      <span className="lib-mn-word">{m.mnemonico}{fresh && <Sparkles size={13} style={{ color: 'var(--violet)', marginLeft: 6 }} aria-label="criado a mais" />}</span>
      <span className="muted small">{m.alvo}</span>
      {open ? <span className="lib-mn-exp">{m.explicacao}</span> : <span className="faint small">Toque para ver o significado</span>}
    </button>
  );
}

function LibThemeCard({ theme: t, planId }: { theme: LibTheme; planId: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const title = wholeThemeTitle(t.title);

  async function more() {
    if (!t.guideId) return;
    setBusy(true); setNote('');
    try {
      const items = await createMnemonics(t.guideId);
      qc.setQueryData<LibTheme[]>(['library', planId], (old) => old?.map((x) => (x.guideId === t.guideId ? { ...x, extra: items } : x)));
      if (!items.length) setNote('Este tema não tem mais listas ou sequências boas para mnemônico.');
    } catch (e) { setNote((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="glass card lib-theme">
      <strong>{title}</strong>
      {(t.mnemonicos.length > 0 || !!t.extra?.length) && (
        <div className="lib-mns">
          {t.mnemonicos.map((m, i) => <Mnemonic key={`m${i}`} m={m} />)}
          {(t.extra ?? []).map((m, i) => <Mnemonic key={`e${i}`} m={m} fresh />)}
        </div>
      )}
      {!t.mnemonicos.length && !t.extra?.length && <p className="faint small" style={{ margin: 0 }}>Sem mnemônicos neste tema ainda.</p>}
      <div className="lib-actions">
        {t.extra === null && t.guideId && (
          <button className="btn ghost sm" disabled={busy} onClick={more}>{busy ? <><span className="spinner" /> Criando…</> : <><Sparkles size={14} /> Criar mais mnemônicos</>}</button>
        )}
        {note && <span className="faint small">{note}</span>}
      </div>
      {!!t.esquema.length && (
        <details className="lib-more">
          <summary><Network size={15} /> Mapa mental <ChevronDown size={15} className="lesson-chevron" /></summary>
          <MindMap title={title} branches={t.esquema} />
        </details>
      )}
      {!!t.gatilhos.length && (
        <details className="lib-more">
          <summary><Zap size={15} /> Gatilhos de prova ({t.gatilhos.length}) <ChevronDown size={15} className="lesson-chevron" /></summary>
          <ul className="lib-cues">{t.gatilhos.map((g, i) => <li key={i}><b>{g.pista}</b> → {g.resposta}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

type DeckCard = { id: string; kind: 'mn' | 'map' | 'cue'; theme: string; front: string; back?: string; esquema?: LibTheme['esquema'] };
const shuffle = <T,>(a: T[]) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j]!, b[i]!]; } return b; };

function buildDeck(themes: LibTheme[]): DeckCard[] {
  const cards = themes.flatMap((t) => {
    const theme = wholeThemeTitle(t.title);
    return [
      ...[...t.mnemonicos, ...(t.extra ?? [])].map((m, i) => ({ id: `${t.taskId}-m${i}`, kind: 'mn' as const, theme, front: `${m.mnemonico}\n${m.alvo}`, back: m.explicacao })),
      ...(t.esquema.length ? [{ id: `${t.taskId}-map`, kind: 'map' as const, theme, front: `Quais são os ramos do mapa de "${theme}"?`, esquema: t.esquema }] : []),
      ...t.gatilhos.map((g, i) => ({ id: `${t.taskId}-c${i}`, kind: 'cue' as const, theme, front: g.pista, back: g.resposta })),
    ];
  });
  return shuffle(cards).slice(0, DECK_MAX);
}

const KIND: Record<DeckCard['kind'], [string, string]> = { mn: ['rc-mnemo', 'Mnemônico: o que significa?'], map: ['rc-recall', 'Mapa mental'], cue: ['rc-cue', 'Gatilho de prova'] };

// Cartões do acervo: lembrar antes de virar. Só treino, sem gravar nada.
function LibraryDeck({ themes, onClose }: { themes: LibTheme[]; onClose: () => void }) {
  const [seed, setSeed] = useState(0);
  const cards = useMemo(() => buildDeck(themes), [themes, seed]); // eslint-disable-line react-hooks/exhaustive-deps
  const [i, setI] = useState(0);
  const [open, setOpen] = useState(false);
  const [missed, setMissed] = useState<DeckCard[]>([]);
  const c = cards[i];
  const answer = (ok: boolean) => { if (!ok && c) setMissed([...missed, c]); setOpen(false); setI(i + 1); };
  const again = () => { setSeed(seed + 1); setI(0); setOpen(false); setMissed([]); };

  return (
    <div className="glass rc">
      <div className="rc-top">
        <div className="rc-row"><strong>Acervo em cartões</strong><button className="link-btn" onClick={onClose}>Voltar ao acervo</button></div>
        <div className="rc-prog" aria-hidden="true">{cards.map((x, k) => <i key={x.id} className={missed.includes(x) ? 'miss' : k < i ? 'done' : k === i ? 'cur' : ''} />)}</div>
        <div className="rc-row muted small">{c ? `${i + 1} de ${cards.length}` : 'Concluído'}</div>
      </div>
      {c ? (
        <div className="rc-stage">
          <div key={c.id} className="rc-card" aria-live="polite">
            <span className={'rc-tag ' + KIND[c.kind][0]}>{KIND[c.kind][1]}</span>
            {c.kind === 'mn' ? <><div className="rc-mn">{c.front.split('\n')[0]}</div><p className="muted" style={{ margin: 0 }}>{c.front.split('\n')[1]}</p></>
              : <p className="rc-big">{c.front}</p>}
            <span className="faint small">{c.theme}</span>
            {open ? (c.kind === 'map' ? <MindMap title={c.theme} branches={c.esquema!} /> : <div className="rc-answer">{c.back}</div>)
              : <button className="rc-reveal" onClick={() => setOpen(true)}>Responda de cabeça. Toque para ver.</button>}
          </div>
          {open && <div className="rc-actions"><button className="btn rc-again" onClick={() => answer(false)}>Não lembrei</button><button className="btn rc-know" onClick={() => answer(true)}>Lembrei</button></div>}
        </div>
      ) : (
        <div className="rc-stage">
          <div className="rc-card rc-end">
            <span className="rc-tag rc-cue">Cartões concluídos</span>
            <div className="rc-score">{cards.length - missed.length}/{cards.length}</div>
            <p className="muted">lembrados de cabeça</p>
            {!!missed.length && <ul className="rc-miss">{missed.map((x) => <li key={x.id}>{x.kind === 'mn' ? `${x.front.split('\n')[0]}: ${x.back}` : x.kind === 'cue' ? `${x.front} → ${x.back}` : `Mapa de ${x.theme}`}</li>)}</ul>}
            <div className="rc-links">
              <button className="btn" onClick={again}><RotateCcw size={15} /> Outros cartões</button>
              <button className="link-btn" onClick={onClose}>Voltar ao acervo</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
