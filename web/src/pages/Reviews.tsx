import { BookX, ChevronDown, Headphones, Layers, Library, Lightbulb, Play, RotateCcw } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { wholeThemeTitle } from '../../../shared/domain/parts.ts';
import { groupReviews, memoryStrength, strengthLabel, upcomingDays } from '../../../shared/domain/theory-reviews.ts';
import { LEVEL_LABEL, type Level } from '../../../shared/domain/tutor.ts';
import { ReviewLibrary } from '../components/ReviewLibrary.tsx';
import { Shell } from '../components/Shell.tsx';
import { fmtDate, SubjectIcon } from '../components/ui.tsx';
import { useReviewToday } from '../lib/reviewToday.ts';
import type { ReviewResult, TheoryReview } from '../lib/theoryReviews.ts';

const RESULT_LABEL: Record<ReviewResult, string> = { lembrei: 'lembrei bem', parcial: 'lembrei em parte', esqueci: 'esqueci' };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const strengthColor = (s: number) => (s >= 70 ? 'var(--lime)' : s >= 40 ? 'var(--cyan)' : 'var(--orange)');
const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
const shortDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' });
const DAY = 864e5;
const ago = (iso: string, today: string) => {
  const n = Math.round((new Date(`${today}T12:00:00`).getTime() - new Date(`${iso.slice(0, 10)}T12:00:00`).getTime()) / DAY);
  return n <= 0 ? 'revisado hoje' : n === 1 ? 'revisado ontem' : `revisado há ${n} dias`;
};

// Tela Revisões: as sugeridas para hoje no topo (um botão abre a sessão), os próximos dias, os atalhos de erros, flashcards,
// conceitos e áudios, e os temas por matéria, da mais fraca para a mais forte. Livre: qualquer tema, a qualquer hora, e a
// revisão sempre conta; a agenda só sugere (sem "vencido" nem "atrasado").
export function ReviewsPage() {
  const r = useReviewToday();
  const [params, setParams] = useSearchParams();
  const tab = params.get('aba') === 'acervo' ? 'acervo' : 'revisar';
  const subtitle = 'Tudo o que você revisa, num lugar só.';
  if (r.active.isLoading || (r.active.data && r.reviews.isLoading)) return <Shell title="Revisões" subtitle={subtitle}><div className="spinner" /></Shell>;
  if (!r.active.data) return <Shell title="Revisões" subtitle={subtitle}><div className="glass card muted">Monte um cronograma para acompanhar as revisões. <Link to="/concursos">Ir para Concursos</Link></div></Shell>;
  if (r.reviews.isError) return <Shell title="Revisões" subtitle={subtitle}><p className="error">{(r.reviews.error as Error).message}</p></Shell>;

  const { subjects, tasks } = r.active.data;
  const rows = r.reviews.data!, t0 = r.today, g = groupReviews(rows, t0);
  const strength = (x: TheoryReview) => memoryStrength(x, t0);
  const overall = avg(rows.map(strength));
  const conceptRows = r.conceptRows.data ?? [];
  const weeklyDays = new Set(tasks.filter((t) => t.kind === 'weekly_review' && !t.done_at).map((t) => t.date));
  const week = upcomingDays(rows, t0);
  const nextDue = g.scheduled[0]?.due_on;

  // Matérias com temas, da mais fraca para a mais forte; dentro, os temas na mesma ordem.
  const bySubject = subjects.map((s, index) => {
    const mine = rows.filter((x) => x.task.subject_id === s.id).sort((a, b) => strength(a) - strength(b) || a.due_on.localeCompare(b.due_on));
    return { s, index, mine, score: avg(mine.map(strength)), suggested: mine.filter((x) => x.status === 'pending' && x.due_on <= t0).length };
  }).filter((x) => x.mine.length).sort((a, b) => a.score - b.score);

  const hero = r.weekly ? (
    <div className="glass rv-hero">
      <div className="rv-hero-main">
        <span className="badge lime">Revisão da semana</span>
        <h2>{r.total ? [r.themes.length && plural(r.themes.length, 'tema', 'temas'), r.nErrors && plural(r.nErrors, 'erro', 'erros'), r.nCards && plural(r.nCards, 'flashcard', 'flashcards'), r.nConcepts && plural(r.nConcepts, 'conceito', 'conceitos')].filter(Boolean).join(' · ') : 'Nada vencido nesta semana'}</h2>
        <p className="muted">Guiada, um tema por vez: cartões, erros do tema e as questões da semana.</p>
      </div>
      <Link className="btn rv-start" to={`/estudo/${r.weekly.id}`}><Play size={18} /> Começar{r.total ? ` · ~${r.minutes} min` : ''}</Link>
    </div>
  ) : r.themes.length ? (
    <div className="glass rv-hero">
      <div className="rv-hero-main">
        <span className="badge lime">Sugeridas para hoje</span>
        <h2>{plural(r.themes.length, 'tema', 'temas')} · cerca de {Math.max(1, r.themes.length * 6)} min</h2>
        <div className="rv-chips">
          {r.themes.map((x) => <span key={x.id} className="rv-chip"><i style={{ background: strengthColor(strength(x)) }} />{wholeThemeTitle(x.task.title)}</span>)}
        </div>
        <p className="faint small">Em cada tema: cartões, os conceitos da aula e as questões que você errou nele. Quer outro tema? Escolha abaixo, por matéria.</p>
      </div>
      <Link className="btn rv-start" to="/revisoes/sessao"><Play size={18} /> Começar</Link>
    </div>
  ) : (
    <div className="glass rv-hero">
      <div className="rv-hero-main">
        <span className="badge lime">Em dia</span>
        <h2>Nenhuma sugestão para hoje</h2>
        <p className="muted">{rows.length ? `Revise quando quiser: comece pelos temas mais fracos ou escolha um abaixo.${nextDue ? ` Próxima sugestão: ${fmtDate(nextDue)}.` : ''}` : 'Concluir uma sessão de teoria coloca o tema aqui.'}</p>
      </div>
      {!!rows.length && <Link className="btn rv-start" to="/revisoes/sessao?materia=todas"><Play size={18} /> Revisar os mais fracos</Link>}
    </div>
  );

  const shortcuts = [
    { to: '/questoes?aba=revisar', icon: BookX, color: 'var(--orange)', title: 'Caderno de erros', n: r.errors, unit: ['questão para refazer', 'questões para refazer'] },
    { to: '/questoes?aba=flashcards', icon: Layers, color: 'var(--violet)', title: 'Flashcards das questões', n: r.cards, unit: ['mnemônico para rever', 'mnemônicos para rever'] },
    { to: '/aprender/revisao', icon: Lightbulb, color: 'var(--cyan)', title: 'Conceitos da Aula guiada', n: r.concepts, unit: ['conceito para revisar', 'conceitos para revisar'] },
  ] as const;

  const rail = (
    <section>
      <h3>Sua memória</h3>
      <div className="rv-ring" style={{ ['--pct' as string]: `${overall}%`, ['--ring' as string]: strengthColor(overall) }}>
        <strong>{rows.length ? `${overall}%` : '—'}</strong><span>{rows.length ? strengthLabel(overall).toLowerCase() : 'sem temas'}</span>
      </div>
      <div className="stats" style={{ marginTop: 14 }}>
        <div className="stat"><strong style={{ color: 'var(--cyan)' }}>{rows.length}</strong><span>temas</span></div>
        <div className="stat"><strong style={{ color: 'var(--lime)' }}>{rows.reduce((a, x) => a + x.reviews, 0)}</strong><span>revisões feitas</span></div>
        <div className="stat"><strong style={{ color: 'var(--violet)' }}>{g.finished.length}</strong><span>consolidados</span></div>
      </div>
      <p className="faint small">Revise qualquer tema quando quiser: toda revisão conta. As sugestões seguem 1, 7 e 30 dias. A força sobe quando você lembra e cai quando esquece ou passa muito tempo sem rever.</p>
      {!!conceptRows.length && (
        <>
          <h3 style={{ marginTop: 18 }}>Conceitos (Aula guiada)</h3>
          <div className="stats">
            {(['dominado', 'em_progresso', 'atencao'] as Level[]).map((lv) => (
              <div key={lv} className="stat"><strong style={{ color: lv === 'dominado' ? 'var(--lime)' : lv === 'atencao' ? 'var(--orange)' : 'var(--cyan)' }}>{conceptRows.filter((c) => c.level === lv).length}</strong><span>{LEVEL_LABEL[lv].toLowerCase()}</span></div>
            ))}
          </div>
        </>
      )}
    </section>
  );

  return (
    <Shell title="Revisões" subtitle={subtitle} rail={rail}>
      <div className="tabs" role="tablist" style={{ marginTop: 0 }}>
        <button role="tab" aria-selected={tab === 'revisar'} className={'tab' + (tab === 'revisar' ? ' on' : '')} onClick={() => setParams({})}><RotateCcw size={16} /> Revisar</button>
        <button role="tab" aria-selected={tab === 'acervo'} className={'tab' + (tab === 'acervo' ? ' on' : '')} onClick={() => setParams({ aba: 'acervo' })}><Library size={16} /> Acervo: mnemônicos e mapas</button>
      </div>
      {tab === 'acervo' ? <ReviewLibrary planId={r.active.data.plan.id} subjects={subjects} /> : <>
      {hero}

      <div className="rv-week" aria-label="Sugestões dos próximos 7 dias">
        {week.map((d) => (
          <div key={d.day} className={'rv-day' + (weeklyDays.has(d.day) ? ' weekly' : '')} title={weeklyDays.has(d.day) ? 'Revisão da semana' : undefined}>
            <span className="faint small">{new Date(`${d.day}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')}</span>
            <strong>{d.count || '·'}</strong>
            <span className="faint small">{weeklyDays.has(d.day) ? 'semana' : d.count === 1 ? 'tema' : d.count ? 'temas' : shortDate(d.day)}</span>
          </div>
        ))}
      </div>

      <div className="rv-shortcuts">
        {shortcuts.map(({ to, icon: Icon, color, title, n, unit }) => (
          <Link key={to} to={to} className="glass rv-tile">
            <Icon size={20} style={{ color }} />
            <strong>{title}</strong>
            <span className="muted small">{n ? `${plural(n, unit[0], unit[1])} hoje` : 'abrir'}</span>
          </Link>
        ))}
        <Link to="/audios" className="glass rv-tile">
          <Headphones size={20} style={{ color: 'var(--lime)' }} />
          <strong>Seus áudios</strong>
          <span className="muted small">revisões em áudio, em playlist</span>
        </Link>
      </div>

      <div className="section-title">
        <h2>Por matéria</h2>
        {!!rows.length && <Link className="btn ghost sm" to="/revisoes/sessao?materia=todas"><Play size={15} /> Revisar os mais fracos</Link>}
      </div>
      {!bySubject.length && <div className="glass card muted">Nenhum tema ainda. Concluir uma sessão de teoria agenda a primeira revisão.</div>}
      <div className="grid" style={{ gap: 12 }}>
        {bySubject.map(({ s, index, mine, score, suggested }) => (
          <details key={s.id} className="glass lesson-group rv-subject" name="review-subjects">
            <summary>
              <SubjectIcon name={s.name} index={index} style={{ width: 38, height: 38 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="rv-subject-name">{s.name}</div>
                <div className="bar" style={{ marginTop: 6 }}><span style={{ width: `${Math.max(score, 3)}%`, background: strengthColor(score) }} /></div>
                <div className="muted small" style={{ marginTop: 6 }}>
                  {plural(mine.length, 'tema', 'temas')} · memória {strengthLabel(score).toLowerCase()} ({score}%){suggested ? ` · ${plural(suggested, 'sugerido', 'sugeridos')} hoje` : ''}
                </div>
              </div>
              <ChevronDown size={16} className="lesson-chevron" />
            </summary>
            <div className="rv-themes">
              <Link className="btn ghost sm" style={{ justifySelf: 'start' }} to={`/revisoes/sessao?materia=${s.id}`}><Play size={15} /> Revisar os mais fracos desta matéria</Link>
              {mine.map((x) => {
                const st = strength(x), isDue = x.status === 'pending' && x.due_on <= t0;
                const when = [isDue ? 'boa hora para revisar' : x.status === 'done' ? 'consolidado' : '', x.last_reviewed_at ? ago(x.last_reviewed_at, t0) : 'ainda sem revisão'].filter(Boolean).join(' · ');
                return (
                  <div key={x.id} className="rv-theme">
                    <span className="rv-meter" title={`Memória ${strengthLabel(st).toLowerCase()}`}><i style={{ height: `${st}%`, background: strengthColor(st) }} /></span>
                    <div style={{ flex: 1, minWidth: 180 }}>
                      <div>{wholeThemeTitle(x.task.title)}</div>
                      <div className="muted small">{[when, x.last_result && `última: ${RESULT_LABEL[x.last_result]}`].filter(Boolean).join(' · ')}</div>
                    </div>
                    <Link className={isDue ? 'btn sm' : 'btn ghost sm'} to={`/revisoes/sessao?tema=${x.id}`}><RotateCcw size={14} /> Revisar</Link>
                  </div>
                );
              })}
            </div>
          </details>
        ))}
      </div>
      </>}
    </Shell>
  );
}
