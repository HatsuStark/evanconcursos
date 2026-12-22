// Artigos que não batem com o assunto da sessão. A IA às vezes nomeia a sessão por um assunto e cita os artigos de outro
// ("Negócio jurídico: condição, termo e encargo (CC, arts. 115 a 120)", quando 115 a 120 é a representação e condição,
// termo e encargo são os arts. 121 a 137): a apostila saía sobre os artigos e as questões, buscadas pelo nome, sobre outro
// assunto. Aqui cada faixa de artigos é comparada com os títulos e capítulos da lei (legal_articles.heading). Quando nenhum
// cabeçalho da faixa fala do assunto e um bloco da lei fala dele com clareza, ou a faixa vai para o bloco (lei citada sem
// artigos no edital) ou a sessão ganha o nome oficial dos artigos (lei que o edital enumera). Na dúvida, fica como veio.
import { normalizeText } from './notice.ts';
import { inRanges, rangesLabel, type ArticleRange, type LawRef } from '../legal/refs.ts';
import type { LawArticle } from './plan-coverage.ts';

// move: a faixa from virou to. rename: os artigos ficaram e o título (e talvez a palavra-chave) mudou.
export type AlignFix = { index: number; law: string; before: string; after: string } & ({ kind: 'move'; from: ArticleRange; to: ArticleRange } | { kind: 'rename'; keyword?: string });

// Palavras que não distinguem assunto (estrutura da lei, ligações, termos jurídicos genéricos).
const STOP = new Set(('parte geral gerais especial livro titulo capitulo secao subsecao disposicao preliminar final transitoria ' +
  'comum outra demais respeito sobre entre pelo pela pelos pelas como para quando onde este esta esse essa aquele ' +
  'contra crime direito norma regra principio especie conceito caracteristica efeito hipotese caso ' +
  'artigo lei codigo civil penal processo constituicao federal estadual municipal').split(' '));

// Forma base da palavra: sem acento, minúscula, sem plural ("condições" → "condicao", "encargos" → "encargo").
function stem(w: string) {
  if (w.endsWith('oes') || w.endsWith('aes')) return w.slice(0, -3) + 'ao';
  if (w.endsWith('ais')) return w.slice(0, -3) + 'al';
  if (w.endsWith('eis')) return w.slice(0, -3) + 'el';
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}
export function words(text: string): string[] {
  const out = new Set<string>();
  for (const raw of normalizeText(text).split(/[^a-z]+/)) {
    if (raw.length < 4 || /^[ivxlcdm]+$/.test(raw)) continue;
    const w = stem(raw);
    if (!STOP.has(w)) out.add(w);
  }
  return [...out];
}

// Mesma palavra ou mesma raiz (cinco primeiras letras).
const near = (a: string, b: string) => a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5));

// Cabeçalho em níveis ("PARTE GERAL › LIVRO III – DOS FATOS JURÍDICOS › …"), sem o rótulo do nível.
const levels = (h = '') => h.split('›').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);

interface Block { path: string[]; depth: number; words: string[]; first: LawArticle; last: LawArticle }
interface LawIndex { articles: LawArticle[]; blocks: Block[]; rare: (w: string) => boolean }

// Blocos da lei: artigos seguidos que dividem o cabeçalho até cada nível. Palavra rara: aparece em poucos cabeçalhos
// diferentes da lei (as que se repetem, como "negócio jurídico" no Código Civil, não apontam lugar nenhum).
function indexLaw(articles: LawArticle[]): LawIndex {
  const blocks: Block[] = [], open: (Block | undefined)[] = [];
  const df = new Map<string, Set<string>>();
  for (const a of articles) {
    const path = levels(a.heading);
    path.forEach((label, d) => {
      const key = path.slice(0, d + 1).join(' › ');
      const cur = open[d];
      if (cur && cur.path.join(' › ') === key) { cur.last = a; return; }
      const b: Block = { path: path.slice(0, d + 1), depth: d, words: words(label), first: a, last: a };
      blocks.push(b); open[d] = b;
      for (const w of b.words) (df.get(w) ?? df.set(w, new Set()).get(w)!).add(key);
    });
    open.length = path.length;
  }
  return { articles, blocks, rare: (w) => (df.get(w)?.size ?? 0) <= 3 };
}

const blockRange = (b: Block): ArticleRange => ({ from: b.first.num, to: b.last.num, ...(b.first.suffix ? { fromSuffix: b.first.suffix } : {}), ...(b.last.suffix ? { toSuffix: b.last.suffix } : {}) });
const inBlock = (ix: LawIndex, b: Block) => {
  const i = ix.articles.indexOf(b.first), j = ix.articles.indexOf(b.last);
  return ix.articles.slice(i, j + 1);
};
// Lista vazia em inRanges é a lei toda; aqui, nenhuma faixa.
const overlaps = (ranges: ArticleRange[], list: LawArticle[]) => ranges.length > 0 && list.some((a) => inRanges(ranges, a.num, a.suffix));

// O assunto da sessão: o título sem a citação da lei, mais a palavra-chave.
const subjectText = (s: { title: string; keyword?: string }) =>
  `${s.title.replace(/\(?\b(?:arts?\.|artigos?)[^()]*\)?/gi, ' ')} ${s.keyword ?? ''}`;

// Número como no texto da lei: ordinal até 9 ("1º"), ponto de milhar ("1.091") e sufixo ("-A").
const artNum = (n: number, suffix?: string) => `${n < 10 ? `${n}º` : n.toLocaleString('pt-BR').replace(/\s/g, '.')}${suffix ? '-' + suffix : ''}`;
const numPattern = (n: number, suffix?: string) => `${n.toLocaleString('pt-BR').replace(/\s/g, '.').replace('.', '\\.?')}[º°o]?${suffix ? `-?${suffix}` : ''}`;

// Troca a faixa velha pela nova no texto do título ("arts. 115 a 120" → "arts. 121 a 137"). Sem a faixa escrita no
// título, null: a sessão fica como veio (título e artigos precisam continuar dizendo a mesma coisa).
function retitle(title: string, from: ArticleRange, to: ArticleRange) {
  const re = new RegExp(`(?<![\\d.])${numPattern(from.from, from.fromSuffix)}\\s+(?:a|até)\\s+${numPattern(from.to, from.toSuffix)}(?![\\d.º°])`);
  if (!re.test(title)) return null;
  return title.replace(re, `${artNum(to.from, to.fromSuffix)} a ${artNum(to.to, to.toSuffix)}`).slice(0, 200);
}

// Nome do nível sem o rótulo e o artigo ("CAPÍTULO II – DA REPRESENTAÇÃO" → "Representação").
function labelName(label: string) {
  const s = label.replace(/^(?:parte|livro|t[ií]tulo|cap[ií]tulo|se[cç][aã]o|subse[cç][aã]o)\s+[ivxlcdm\d]+[º°]?\s*[–—-]?\s*/i, '')
    .replace(/^(?:d[oa]s?|de)\s+/i, '').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1).toLowerCase() : '';
}
// Assunto oficial de uma faixa: o nível mais fundo que todos os artigos dela dividem.
function rangeName(arts: LawArticle[]) {
  const paths = arts.map((a) => levels(a.heading));
  let d = 0;
  while (paths.every((p) => d < p.length && p[d] === paths[0]![d])) d++;
  return d ? labelName(paths[0]![d - 1]!) : '';
}
const joinNames = (list: string[]) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} e ${list.at(-1)!.toLowerCase()}` : list[0] ?? '');

// Confere as faixas de cada sessão. articlesOf: artigos da lei em ordem, com o cabeçalho (null se não houver no banco).
// strict: leis que o edital enumera artigo por artigo. Nelas os artigos valem e o que está errado é o nome: título e
// palavra-chave são refeitos pelo assunto oficial (o edital pede 115 a 120 do CC; a sessão se chamava "condição, termo e
// encargo" e as questões, buscadas por esse nome, vinham de artigos fora do edital). Nas demais, a faixa vai para o bloco
// da lei que tem o nome do assunto.
export function alignRefsToSubject<T extends { title: string; keyword?: string; refs?: LawRef[] | null }>(
  list: T[], articlesOf: (law: string) => LawArticle[] | null | undefined, cite: (law: string) => string, strict: Set<string> = new Set(),
): { sessions: T[]; fixes: AlignFix[] } {
  const indexes = new Map<string, LawIndex | null>();
  const ix = (law: string) => {
    if (!indexes.has(law)) { const arts = articlesOf(law); indexes.set(law, arts?.some((a) => a.heading) ? indexLaw(arts) : null); }
    return indexes.get(law)!;
  };
  const sessions = list.map((s) => ({ ...s, refs: s.refs ? s.refs.map((r) => ({ ...r, ranges: [...r.ranges] })) : s.refs }));
  const fixes: AlignFix[] = [];
  sessions.forEach((s, i) => {
    const withArts = (s.refs ?? []).filter((r) => r.ranges.length);
    for (const ref of s.refs ?? []) {
      const law = ix(ref.law);
      if (!law) continue;
      const fixed = strict.has(ref.law);
      const all = words(subjectText(s)), subject = all.filter(law.rare);
      if (subject.length < 2) continue;
      const misnamed: ArticleRange[] = [];
      ref.ranges.forEach((range, k) => {
        // Artigo único é citação precisa (CF, art. 37): não se mexe.
        if (range.from === range.to) return;
        const inRange = law.articles.filter((a) => inRanges([range], a.num, a.suffix));
        if (inRange.length < 2) return;
        // Blocos cujo nome é o assunto da sessão (ao menos duas palavras raras dele e quase todo o nome dentro do assunto),
        // fora das faixas da sessão (assunto que outra faixa dela cobre está explicado). Para mover a faixa, também fora do
        // que outra sessão já estuda.
        const scored = law.blocks.map((b) => {
          const hit = b.words.filter((w) => subject.includes(w));
          const ok = hit.length >= 2 && hit.length >= 0.6 * b.words.length;
          return { b, score: ok ? hit.length : 0 };
        }).filter(({ b, score }) => {
          if (!score) return false;
          const arts = inBlock(law, b);
          if (arts.length < 2 || overlaps(ref.ranges, arts)) return false;
          if (fixed) return true;
          return !sessions.some((o, j) => j !== i && (o.refs ?? []).some((r) => r.law === ref.law && overlaps(r.ranges, arts)));
        });
        if (!scored.length) return;
        const top = Math.max(...scored.map((x) => x.score));
        const best = scored.filter((x) => x.score === top);
        // Empate só vale entre blocos encaixados (capítulo e a seção única dele): fica o de fora. Blocos diferentes: dúvida.
        const outer = best.reduce((a, x) => (x.b.depth < a.b.depth ? x : a));
        if (best.some((x) => { const arts = inBlock(law, x.b); return !arts.every((a) => inBlock(law, outer.b).includes(a)); })) return;
        // A faixa fala do assunto? Olha os níveis do cabeçalho abaixo do que ela divide com o bloco (no Código Civil, o
        // "Do Negócio Jurídico" de cima é comum aos dois e não conta). Qualquer palavra do assunto vale, rara ou não, e a
        // mesma raiz basta ("mediadores" e "mediação"). Nível sem nome ("CAPÍTULO III", "Seção I") não diz nada: na dúvida,
        // conta como se falasse.
        const common = (path: string[]) => { let d = 0; while (d < path.length && d < outer.b.path.length && path[d] === outer.b.path[d]) d++; return d; };
        const talks = inRange.some((a) => {
          const path = levels(a.heading);
          return !path.length || path.slice(common(path)).some((label) => { const ws = words(label); return !ws.length || ws.some((w) => all.some((x) => near(w, x))); });
        });
        if (talks) return;
        if (fixed) { misnamed.push(range); return; }
        const to = blockRange(outer.b), before = s.title;
        const title = retitle(s.title, range, to);
        if (!title) return;
        s.title = title;
        ref.ranges[k] = to;
        fixes.push({ kind: 'move', index: i, law: ref.law, from: range, to, before, after: s.title });
      });
      // Nome novo só em sessão de uma lei e quando o que não bate é a maior parte dos artigos (faixa pequena que o título
      // não cita é omissão, não erro): o assunto oficial de cada faixa, na ordem, com a citação refeita.
      if (!misnamed.length || withArts.length !== 1) continue;
      const count = (rs: ArticleRange[]) => law.articles.filter((a) => !a.revoked && inRanges(rs, a.num, a.suffix)).length;
      if (count(misnamed) * 2 < count(ref.ranges)) continue;
      const nameOf = (r: ArticleRange) => rangeName(law.articles.filter((a) => inRanges([r], a.num, a.suffix)));
      const names = [...new Set(ref.ranges.map(nameOf))];
      if (!names.length || names.some((n) => !n)) continue;
      const before = s.title, head = joinNames(names);
      s.title = `${head}: ${cite(ref.law)}, ${rangesLabel(ref)}`.slice(0, 200);
      // Palavra-chave com assunto que os artigos não têm (palavra rara da lei fora dos cabeçalhos deles) vira o assunto
      // oficial das faixas que não batiam: é por ela que as questões são buscadas.
      const kw = words(s.keyword ?? '');
      const heads = ref.ranges.flatMap((r) => law.articles.filter((a) => inRanges([r], a.num, a.suffix)).flatMap((a) => levels(a.heading).flatMap(words)));
      const keeps = kw.length > 0 && kw.filter(law.rare).every((w) => heads.some((h) => near(w, h)));
      const keyword = keeps ? s.keyword : joinNames([...new Set(misnamed.map(nameOf))]).toLowerCase().slice(0, 80);
      (s as { keyword?: string }).keyword = keyword;
      fixes.push({ kind: 'rename', index: i, law: ref.law, before, after: s.title, ...(keyword !== list[i]!.keyword ? { keyword } : {}) });
    }
  });
  return { sessions, fixes };
}
