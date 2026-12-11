import {
  Accessibility, ArrowRightLeft, Baby, BookOpen, Brain, Building2, Calculator, Car, ChartColumn, CircleCheck, ClipboardList, Clock, Cog, Coins,
  FileText, Gavel, Globe, Handshake, House, KeyRound, Landmark, Lightbulb, Link, Lock, Mail, Map, MessageSquare, Monitor, Pencil, Puzzle, Scale,
  Search, Shield, Siren, Stamp, Target, TriangleAlert, User, Users, Ban, Workflow, type LucideIcon,
} from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { splitMarks } from '../../../shared/ai/marks.ts';
import type { Ficha as FichaData } from '../../../shared/ai/guide.ts';

// Nome do ícone (escolhido pela IA numa lista fixa, FICHA_ICONS) → desenho. Nome desconhecido cai no livro.
const ICONS: Record<string, LucideIcon> = {
  lei: Landmark, martelo: Gavel, balanca: Scale, escudo: Shield, documento: FileText, carimbo: Stamp, prazo: Clock, dinheiro: Coins, pessoa: User,
  pessoas: Users, acordo: Handshake, crianca: Baby, predio: Building2, casa: House, mapa: Map, alerta: TriangleAlert, proibido: Ban, certo: CircleCheck,
  lupa: Search, chave: KeyRound, cadeado: Lock, livro: BookOpen, lampada: Lightbulb, alvo: Target, engrenagem: Cog, fluxo: Workflow, troca: ArrowRightLeft,
  grafico: ChartColumn, calculadora: Calculator, computador: Monitor, mensagem: MessageSquare, carta: Mail, mundo: Globe, acessibilidade: Accessibility,
  sirene: Siren, corrente: Link, cerebro: Brain, quebra_cabeca: Puzzle, carro: Car,
};
const Icon = ({ name, size = 22 }: { name: string; size?: number }) => { const C = ICONS[name] ?? BookOpen; return <C size={size} aria-hidden="true" />; };
// Termo-chave entre **duplo asterisco** vira negrito.
const Rich = ({ t }: { t: string }) => <>{splitMarks(t).map((p, i) => (p.bold ? <b key={i}>{p.text}</b> : <span key={i}>{p.text}</span>))}</>;
const plain = (t: string) => t.replace(/\*\*/g, '');

// Ficha de uma página da revisão curta (review-v4): conceito-chave, 4 blocos em volta do ícone do tema, síntese em
// fórmula e os quadros de prova. Campo vazio (a conferência pode ter tirado) não aparece.
export function Ficha({ title, f, banca, big }: { title: string; f: FichaData; banca?: string; big?: boolean }) {
  const tile = (icon: LucideIcon, label: string, body: ReactNode, tone: 'dark' | 'red' = 'dark', wide = false) => {
    const I = icon;
    return (
      <div className={`fc-tile${wide ? ' wide' : ''}`}>
        <I size={26} className="fc-tile-ico" aria-hidden="true" />
        <div><span className={`fc-chip ${tone}`}>{label}</span><div className="fc-tile-body">{body}</div></div>
      </div>
    );
  };
  return (
    <div className={`ficha${big ? ' big' : ''}`}>
      <header className="fc-head">
        <h3>{title}</h3>
        {f.subtitulo && <p>{f.subtitulo}</p>}
      </header>
      {f.conceito_chave && (
        <div className="fc-key"><Lightbulb size={26} aria-hidden="true" /><span className="fc-chip dark big">Conceito-chave</span><p><Rich t={f.conceito_chave} /></p></div>
      )}
      <div className="fc-blocks">
        <div className="fc-center" aria-hidden="true"><Icon name={f.icone} size={44} /></div>
        {f.blocos.filter((b) => b.itens.length).map((b, i) => (
          <section key={i} className="fc-block" style={{ gridArea: `b${i}` } as CSSProperties}>
            <span className={`fc-chip ${i % 3 === 0 ? 'dark' : 'red'} big`}>{plain(b.titulo)}</span>
            <div className="fc-block-body">
              <span className="fc-block-ico"><Icon name={b.icone} /></span>
              <ul>{b.itens.map((x, j) => <li key={j}><Rich t={x} /></li>)}</ul>
            </div>
          </section>
        ))}
      </div>
      {f.sintese && <div className="fc-sum"><ClipboardList size={24} aria-hidden="true" /><span className="fc-chip lime big">Síntese</span><strong>{plain(f.sintese)}</strong></div>}
      <div className="fc-tiles">
        {f.como_cai.afirmacao && tile(Target, 'Como cai na questão', <>
          <p><b>Julgue:</b> {f.como_cai.afirmacao}</p>
          <p><b className={f.como_cai.gabarito === 'Certo' ? 'fc-ok' : 'fc-bad'}>{f.como_cai.gabarito}.</b> {f.como_cai.explicacao}</p>
        </>)}
        {f.distincao.explicacao && tile(Scale, 'Distinção essencial', <><p><b>{f.distincao.termos}</b></p><p>{f.distincao.explicacao}</p></>)}
        {f.exemplo.solucao && tile(MessageSquare, 'Exemplo curto', <><p><b>Situação:</b> {f.exemplo.situacao}</p><p><b>Solução:</b> {f.exemplo.solucao}</p></>, 'dark', true)}
        {f.pegadinha.explicacao && tile(TriangleAlert, `Pegadinha${banca ? ` ${banca}` : ''}`, <><p>{f.pegadinha.frase}</p><p><b className="fc-bad">Errado.</b> {f.pegadinha.explicacao}</p></>, 'red')}
        {!!f.passo_mental.length && tile(Brain, 'Passo mental', <p className="fc-steps">{f.passo_mental.map((s, i) => <span key={i}>{i > 0 && ' → '}{s}</span>)}</p>)}
      </div>
      {!!f.para_fixar.length && (
        <div className="fc-fix"><Pencil size={22} aria-hidden="true" /><span className="fc-chip dark big">Para fixar</span>
          <ul>{f.para_fixar.map((q, i) => <li key={i}>{q}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

// Mnemônico no mesmo visual da ficha: cabeçalho forte, a sigla grande (em letras separadas quando é sigla) e a decifração.
// collapsed: só a sigla e o alvo, com "toque para ver" (Acervo).
export function MnemonicCard({ m, collapsed, extra }: { m: { alvo: string; mnemonico: string; explicacao: string }; collapsed?: boolean; extra?: ReactNode }) {
  const word = m.mnemonico.trim(), acronym = /^[A-ZÁÉÍÓÚÂÊÔÃÕÇ]{2,9}$/.test(word);
  return (
    <div className="mn-card">
      <span className="fc-chip dark">Mnemônico</span>
      <span className="mn-alvo">{m.alvo}</span>
      <div className="mn-word" aria-label={word}>
        {acronym ? [...word].map((c, i) => <span key={i} className="mn-letter" aria-hidden="true">{c}</span>) : <strong>{word}</strong>}
        {extra}
      </div>
      {collapsed ? <span className="faint small">Toque para ver o significado</span> : <p className="mn-exp">{m.explicacao}</p>}
    </div>
  );
}
