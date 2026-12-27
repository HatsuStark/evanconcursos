import { CalendarDays, ClipboardList, FileText, LayoutDashboard, Library, ListChecks, PenLine, RotateCcw, UserRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { ContestSwitcher } from './ContestSwitcher.tsx';
import { DictionaryButton } from './DictionaryButton.tsx';
import { FeedbackButton } from './FeedbackButton.tsx';
import { useReviewToday } from '../lib/reviewToday.ts';

const NAV = [
  { to: '/', label: 'Hoje', icon: LayoutDashboard, end: true },
  { to: '/cronograma', label: 'Cronograma', icon: CalendarDays },
  { to: '/edital', label: 'Edital', icon: ClipboardList },
  { to: '/questoes', label: 'Questões', icon: ListChecks },
  { to: '/revisoes', label: 'Revisões', icon: RotateCcw },
  { to: '/materiais', label: 'Meus materiais', icon: Library },
  { to: '/discursivas', label: 'Discursivas', icon: PenLine },
  { to: '/concursos', label: 'Concursos', icon: FileText },
];

// Layout do app: barra lateral de ícones, conteúdo e painel direito (contexto secundário).
// focus: modo foco do estudo, só o conteúdo e as ações (sem título, barra lateral nem painel direito).
export function Shell({ title, subtitle, actions, rail, focus, children }: {
  title: string; subtitle?: string; actions?: ReactNode; rail?: ReactNode; focus?: boolean; children: ReactNode;
}) {
  // Revisões: uma bolinha discreta quando há revisão sugerida para hoje (ou a revisão da semana aberta).
  const review = useReviewToday();
  const suggested = review.total > 0 || !!review.weekly || review.deckToday > 0;
  return (
    <div className={'app' + (rail ? '' : ' no-rail') + (focus ? ' focus' : '')}>
      <nav className="sidebar" aria-label="Navegação principal">
        <div className="logo" aria-hidden>E</div>
        {NAV.map(({ to, label, icon: Icon, end }) => {
          const dot = to === '/revisoes' && suggested;
          const name = dot ? `${label} (há revisão sugerida para hoje)` : label;
          return (
            <NavLink key={to} to={to} end={end} className={({ isActive }) => 'nav-item' + (isActive ? ' active' : '')} title={name} aria-label={name}>
              <Icon size={22} />
              {dot && <span className="nav-dot" aria-hidden />}
            </NavLink>
          );
        })}
        <div className="nav-spacer" />
        <NavLink to="/conta" className={({ isActive }) => 'nav-item secondary-nav' + (isActive ? ' active' : '')} title="Conta" aria-label="Conta">
          <UserRound size={20} />
        </NavLink>
      </nav>
      <main className="main">
        {!focus && <Link to="/conta" className="account-link" title="Conta" aria-label="Conta"><UserRound size={18} /></Link>}
        {!focus && <ContestSwitcher />}
        <header className="page-head">
          {!focus && (
            <div>
              <h1>{title}</h1>
              {subtitle && <p>{subtitle}</p>}
            </div>
          )}
          {actions}
        </header>
        {children}
      </main>
      {rail && <aside className="rail">{rail}</aside>}
      <DictionaryButton />
      {!focus && <FeedbackButton />}
    </div>
  );
}
