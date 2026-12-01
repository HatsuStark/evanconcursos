// Cobertura de artigos do cronograma. A IA escolhe os artigos de cada sessão, e a correção das sessões (repairSessions)
// só garante que todo TÓPICO do edital caiu numa sessão: "Lei 12.153/2009" (a lei toda) podia virar uma sessão só dos
// arts. 2º a 8º, e "CPC, arts. 188 a 275" podia perder os arts. 233 a 237 entre duas sessões. Aqui se compara o que o
// edital pede, artigo por artigo (texto oficial no banco), com o que as sessões cobrem, e o que falta entra na sessão
// mais próxima da mesma lei. Usado na montagem (plan-design) e no conserto dos planos já gravados (scripts/plan-coverage.ts).
import { findLawRefs, inRanges, mergeLawRefs, rangesLabel, type ArticleRange, type LawRef } from '../legal/refs.ts';
import { lawByKey, type LawEntry } from '../legal/registry.ts';

// Artigo do texto oficial (legal_articles), na ordem da lei.
export interface LawArticle { num: number; suffix: string; revoked: boolean; heading?: string }
// O que um tópico do edital pede de uma lei. ranges vazio = a lei inteira.
export interface RequiredLaw { law: string; topic: number; ranges: ArticleRange[] }
export interface ArticleGap { law: string; topic: number; ranges: ArticleRange[] }

// Lei inteira só quando o tópico é só a citação dela ("3.3. Lei n.º 12.153 de 22/12/2009."). "Constituição Federal:
// princípios fundamentais" ou "Lei 8.112/90: regime disciplinar" pedem um assunto, não a lei toda.
const FILLER = /\b(n[º°o.]*|de|da|do|das|dos|e|lei|leis|federal|estadual|complementar|decreto|ordinária|suas|alterações|posteriores|atualizad[ao]s?|vigente|redação|dada|pela|texto|integral|na|no|com)\b/gi;
export function isBareLawTopic(text: string, law: LawEntry) {
  if (/\bart(s?\.|igos?)/i.test(text) || !new RegExp(law.match.source, 'i').test(text)) return false;
  let rest = text.replace(new RegExp(law.match.source, 'gi'), ' ');
  for (const w of law.name.split(/\s+/).filter((x) => x.length >= 3)) rest = rest.replace(new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), ' ');
  const words = rest.replace(FILLER, ' ').replace(/[\d\W_]+/g, ' ').split(' ').filter((w) => w.length >= 3);
  return words.length <= 1;
}

// O que cada tópico pede: artigos citados (faixas) ou a lei inteira (tópico que é só a lei).
export function requiredLaws(topics: string[], subject: string, extra: LawEntry[] = []): RequiredLaw[] {
  return topics.flatMap((text, topic) => findLawRefs(text, subject, extra).flatMap((r) => {
    if (r.ranges.length) return [{ law: r.law, topic, ranges: r.ranges }];
    const law = lawByKey(r.law, extra);
    return law && isBareLawTopic(text, law) ? [{ law: r.law, topic, ranges: [] }] : [];
  }));
}

// Artigos vigentes pedidos e que nenhuma sessão cobre, em faixas. Revogado no meio não quebra a faixa (não há o que ler
// nele); artigo coberto quebra. Sessão com a lei sem faixa (lei inteira) cobre tudo dela.
export function articleGaps(required: (RequiredLaw & { articles: LawArticle[] })[], sessions: { refs?: LawRef[] | null }[]): ArticleGap[] {
  const out: ArticleGap[] = [];
  const seen = new Set<string>();
  for (const req of required) {
    const refs = sessions.flatMap((s) => (s.refs ?? []).filter((r) => r.law === req.law));
    const covered = (a: LawArticle) => refs.some((r) => inRanges(r.ranges, a.num, a.suffix));
    let run: { first: LawArticle; last: LawArticle } | null = null;
    const ranges: ArticleRange[] = [];
    const close = () => {
      if (!run) return;
      ranges.push({ from: run.first.num, to: run.last.num, ...(run.first.suffix ? { fromSuffix: run.first.suffix } : {}), ...(run.last.suffix ? { toSuffix: run.last.suffix } : {}) });
      run = null;
    };
    for (const a of req.articles) {
      if (!inRanges(req.ranges, a.num, a.suffix)) continue;
      const key = `${req.law}:${a.num}${a.suffix}`;
      if (a.revoked) continue;
      if (covered(a) || seen.has(key)) { close(); continue; }
      seen.add(key);
      if (run) run.last = a; else run = { first: a, last: a };
    }
    close();
    if (ranges.length) out.push({ law: req.law, topic: req.topic, ranges });
  }
  return out;
}

// Distância entre a faixa que falta e as faixas de uma sessão (0 = encostadas ou sobrepostas).
function distance(gap: ArticleRange, ranges: ArticleRange[]) {
  return Math.min(...ranges.map((r) => (gap.from > r.to ? gap.from - r.to : gap.to < r.from ? r.from - gap.to : 0)));
}

export interface GapFix { index: number; law: string; ranges: ArticleRange[]; before: string; after: string }

// Põe cada faixa que falta na sessão mais próxima da mesma lei (pelos números dos artigos; empate, a anterior), entre as
// que `eligible` aceita (ex.: só sessões ainda não estudadas). Sem sessão da lei: a que tem o tópico; sem ela, a última
// aceita. A sessão ganha a faixa nos refs, a citação no título (para a lei seca, a apostila e as questões) e o tópico.
// `topicBase`: 1 quando os tópicos das sessões são os números da IA (1-based), 0 quando já são índices.
export function fillArticleGaps<T extends { title: string; topics: number[]; refs?: LawRef[] | null }>(
  list: T[], gaps: ArticleGap[], cite: (law: string) => string, opts: { topicBase?: number; eligible?: (s: T, i: number) => boolean } = {},
): { sessions: T[]; fixes: GapFix[] } {
  const base = opts.topicBase ?? 0, ok = (s: T, i: number) => opts.eligible?.(s, i) ?? true;
  const sessions = list.map((s) => ({ ...s }));
  const add = new Map<number, Map<string, { ranges: ArticleRange[]; topics: Set<number> }>>();
  for (const g of gaps) {
    for (const range of g.ranges) {
      let best = -1, bestD = Infinity;
      sessions.forEach((s, i) => {
        if (!ok(s, i)) return;
        const own = (s.refs ?? []).filter((r) => r.law === g.law && r.ranges.length).flatMap((r) => r.ranges);
        if (!own.length) return;
        const d = distance(range, own);
        if (d < bestD) { best = i; bestD = d; }
      });
      if (best < 0) best = sessions.findIndex((s, i) => ok(s, i) && s.topics.includes(g.topic + base));
      if (best < 0) for (let i = sessions.length - 1; i >= 0 && best < 0; i--) if (ok(sessions[i]!, i)) best = i;
      if (best < 0) continue;
      const byLaw = add.get(best) ?? new Map();
      const cur = byLaw.get(g.law) ?? { ranges: [], topics: new Set<number>() };
      cur.ranges.push(range); cur.topics.add(g.topic + base);
      byLaw.set(g.law, cur); add.set(best, byLaw);
    }
  }
  const fixes: GapFix[] = [];
  for (const [i, byLaw] of [...add].sort((a, b) => a[0] - b[0])) {
    const s = sessions[i]!, before = s.title;
    let title = s.title, refs = s.refs ?? [], topics = [...s.topics];
    let rebuild = false;
    for (const [law, { ranges, topics: ts }] of byLaw) {
      const sorted = [...ranges].sort((a, b) => a.from - b.from);
      // Lei que a sessão já tinha: a citação dela é refeita com tudo (antes saía "Estatuto SP, arts. 11, 13 e 14; Lei SP
      // 10.261/1968, arts. 1, 3, 4", a mesma lei duas vezes). Lei nova: vai no fim.
      if (refs.some((r) => r.law === law && r.ranges.length)) rebuild = true;
      else title = `${title}; ${cite(law)}, ${rangesLabel({ law, ranges: sorted })}`;
      refs = mergeLawRefs(refs, [{ law, ranges: sorted }]);
      topics = [...new Set([...topics, ...ts])].sort((a, b) => a - b);
      fixes.push({ index: i, law, ranges: sorted, before, after: '' });
    }
    if (rebuild) title = titleWithRefs(s, refs, cite);
    // Título cabe em 200 caracteres (limite da IA e do banco é 300); os refs guardam a lista completa.
    sessions[i] = { ...s, title: title.slice(0, 200), refs, topics };
    for (const f of fixes) if (f.index === i) f.after = sessions[i]!.title;
  }
  return { sessions, fixes };
}

// Como citar a lei num título para findLawRefs achá-la de novo: a sigla, se o registro a reconhece; senão o nome.
export const lawCite = (key: string, extra: LawEntry[] = []) => {
  const law = lawByKey(key, extra);
  if (!law) return key;
  return new RegExp(law.match.source, 'i').test(law.short) ? law.short : law.name;
};

// ---------- artigos do edital: assunto e limite ----------
// A IA dava nome à sessão pelo número dos artigos, sem saber do que tratam: os arts. 11, 13 e 14 do Estatuto paulista
// (provimento e nomeação) viraram "Deveres e responsabilidades", e uma sessão dos arts. 241 a 251 (deveres, que o
// edital não pedia) apareceu para completar. O prompt passa a levar o assunto oficial (título/capítulo da lei) de cada
// artigo pedido, e a resposta é podada ao que o edital cita.

// Últimos dois níveis do cabeçalho ("TÍTULO II — ... › CAPÍTULO II — Das Nomeações › SEÇÃO I — Das Formas de Nomeação"
// → "CAPÍTULO II — Das Nomeações › SEÇÃO I — Das Formas de Nomeação"), sem espaços sobrando.
const headingTail = (h = '') => h.split('›').map((x) => x.replace(/\s+/g, ' ').replace(/\s*[–—-]\s*$/, '').trim()).filter(Boolean).slice(-2).join(' › ');

// Artigos vigentes pedidos de cada lei, sem repetir, na ordem da lei.
function askedArticles(required: (RequiredLaw & { articles: LawArticle[] })[]) {
  const by = new Map<string, LawArticle[]>();
  for (const req of required) {
    if (!req.ranges.length) continue;
    const list = by.get(req.law) ?? [];
    for (const a of req.articles) if (!a.revoked && inRanges(req.ranges, a.num, a.suffix) && !list.some((x) => x.num === a.num && x.suffix === a.suffix)) list.push(a);
    by.set(req.law, list);
  }
  for (const list of by.values()) list.sort((a, b) => a.num - b.num || a.suffix.localeCompare(b.suffix));
  return by;
}

// Artigos em faixas: vizinhos na lista e no número ("1, 3, 4, 11" → 1; 3 a 4; 11).
function toRanges(list: LawArticle[]): ArticleRange[] {
  const out: ArticleRange[] = [];
  for (const a of list) {
    const last = out.at(-1);
    if (last && !a.suffix && !last.toSuffix && a.num === last.to + 1) { last.to = a.num; continue; }
    out.push({ from: a.num, to: a.num, ...(a.suffix ? { fromSuffix: a.suffix, toSuffix: a.suffix } : {}) });
  }
  return out;
}

// Linhas para o prompt: "Lei SP 10.261/1968, arts. 11: CAPÍTULO I — Do Provimento". Artigos seguidos com o mesmo
// assunto vão juntos. Só leis com artigos citados no edital (lei inteira: a escolha dos assuntos é da IA).
export function editalArticleGuide(required: (RequiredLaw & { articles: LawArticle[] })[], cite: (law: string) => string, max = 150): string[] {
  const lines: string[] = [];
  for (const [law, list] of askedArticles(required)) {
    let group: LawArticle[] = [], head = '';
    const flush = () => { if (group.length) lines.push(`${cite(law)}, ${rangesLabel({ law, ranges: toRanges(group) })}: ${head || 'sem título na lei'}`); group = []; };
    for (const a of list) {
      const h = headingTail(a.heading);
      if (h !== head) { flush(); head = h; }
      group.push(a);
    }
    flush();
  }
  return lines.slice(0, max);
}

// Leis que o edital da matéria só cita com artigos enumerados (nenhum tópico pede a lei inteira ou um assunto dela sem
// artigo): nelas, artigo fora da lista não entra em sessão.
export function strictLaws(topics: string[], subject: string, extra: LawEntry[] = []): Set<string> {
  const refs = topics.flatMap((t) => findLawRefs(t, subject, extra));
  return new Set(refs.map((r) => r.law).filter((law) => refs.filter((r) => r.law === law).every((r) => r.ranges.length)));
}

// Título refeito: o assunto (antes dos dois-pontos; sem ele, a palavra-chave) e a citação de cada lei com os artigos em
// ordem. Usado quando os artigos da sessão mudaram e a citação do título deixou de bater.
function titleWithRefs(s: { title: string; keyword?: string }, refs: LawRef[], cite: (law: string) => string) {
  const head = (/^(.{3,90}?):\s/.exec(s.title)?.[1] ?? s.keyword ?? '').trim();
  // Faixas encostadas viram uma só ("1, 2 a 8, 9 a 29" → "1 a 29"); os refs continuam como estão.
  const joined = (ranges: ArticleRange[]) => [...ranges].sort((a, b) => a.from - b.from || (a.fromSuffix ?? '').localeCompare(b.fromSuffix ?? ''))
    .reduce<ArticleRange[]>((out, r) => {
      const last = out.at(-1);
      if (last && !last.toSuffix && !r.fromSuffix && r.from <= last.to + 1) out[out.length - 1] = { ...last, to: Math.max(last.to, r.to), ...(r.to > last.to && r.toSuffix ? { toSuffix: r.toSuffix } : {}) };
      else out.push({ ...r });
      return out;
    }, []);
  const cites = refs.filter((r) => r.ranges.length).map((r) => `${cite(r.law)}, ${rangesLabel({ law: r.law, ranges: joined(r.ranges) })}`).join('; ');
  return (head && cites ? `${head}: ${cites}` : head || cites || s.title).slice(0, 200);
}

export interface TrimFix { index: number; law: string; before: string; after: string | null }

// Poda os artigos que o edital não pede, nas leis de `strict` (com os artigos pedidos já lidos do banco). Sessão que só
// tinha esses artigos sai (after null), desde que sobre outra; a que perdeu parte ganha o título refeito com os artigos
// que ficaram. Os índices de `removed` são das sessões recebidas.
export function trimToEdital<T extends { title: string; keyword?: string; refs?: LawRef[] | null }>(
  list: T[], required: (RequiredLaw & { articles: LawArticle[] })[], strict: Set<string>, cite: (law: string) => string,
): { sessions: T[]; removed: number[]; fixes: TrimFix[] } {
  const asked = askedArticles(required);
  const sessions = list.map((s) => ({ ...s }));
  const fixes: TrimFix[] = [], removed: number[] = [];
  sessions.forEach((s, i) => {
    const refs = s.refs ?? [];
    let changed = false;
    const kept = refs.flatMap((r) => {
      const allowed = asked.get(r.law);
      if (!strict.has(r.law) || !allowed?.length || !r.ranges.length) return [r];
      const ranges = toRanges(allowed.filter((a) => inRanges(r.ranges, a.num, a.suffix)));
      if (rangesLabel({ law: r.law, ranges }) === rangesLabel(r)) return [r];
      changed = true;
      fixes.push({ index: i, law: r.law, before: s.title, after: null });
      return ranges.length ? [{ law: r.law, ranges }] : [];
    });
    if (!changed) return;
    if (!kept.length && refs.length) { removed.push(i); return; }
    sessions[i] = { ...s, refs: kept, title: titleWithRefs(s, kept, cite) };
    for (const f of fixes) if (f.index === i) f.after = sessions[i]!.title;
  });
  // Nunca esvazia a matéria: sem sessão sobrando, fica tudo como veio.
  if (removed.length === sessions.length) return { sessions: list.map((s) => ({ ...s })), removed: [], fixes: [] };
  return { sessions, removed, fixes };
}
