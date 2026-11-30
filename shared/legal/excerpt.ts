// Texto dos artigos que vai para a IA. Artigo longo (CF, art. 5º, com 78 incisos) não cabe inteiro ao lado dos demais:
// se o título ou os tópicos citam incisos dele ("art. 5º, incisos XXXVI a LXXVIII"), vão o caput, esses incisos e os
// parágrafos; o resto do orçamento é dividido entre os artigos sem caber, e o corte fica marcado no texto.

// Teto da soma dos trechos de uma sessão (o mesmo de antes: 25 artigos de até 1.500 caracteres).
export const LAW_BUDGET = 37_500;
export const CUT_MARK = '[… trecho cortado por tamanho; o restante do artigo está na lei seca]';

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
export function romanToInt(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN[s[i]!] ?? 0, next = ROMAN[s[i + 1]!] ?? 0;
    n += v < next ? -v : v;
  }
  return n;
}

const INCISO_LINE = /^([IVXLC]{1,7})\s*[-–—]/;
const PARAGRAPH_LINE = /^(§|Par[áa]grafo\s+[úu]nico)/i;

// Incisos citados para o artigo `label` no texto (título, tópicos): "art. 5º, incisos XXXVI a LXXVIII", "art. 5º, XI e LXVIII".
export function citedIncisos(label: string, context: string): { from: number; to: number }[] {
  const num = label.replace(/\./g, '').replace(/-/g, '\\s*-?\\s*');
  const art = new RegExp(String.raw`\bart(?:igo)?s?\.?\s*${num}\s*(?:º|°|o\b)?(?![\d-])`, 'gi');
  const out: { from: number; to: number }[] = [];
  for (const m of context.matchAll(art)) {
    // Só o trecho logo depois do artigo, até o próximo artigo, ";" ou quebra de linha.
    const seg = context.slice(m.index! + m[0].length).split(/[;\n]|\bart(?:igo)?s?\b\.?/i)[0]!.slice(0, 160);
    if (!/^\s*,?\s*(?:inc(?:iso)?s?\.?\s*)?[IVXLC]{1,7}\b/.test(seg)) continue;
    for (const r of seg.matchAll(/\b([IVXLC]{1,7})\b(?:\s*(?:a|até|ao|-|–)\s*\b([IVXLC]{1,7})\b)?/g)) {
      const from = romanToInt(r[1]!), to = r[2] ? romanToInt(r[2]) : from;
      if (from > 0 && to >= from) out.push({ from, to });
    }
  }
  return out;
}

// Caput, os incisos pedidos (com suas alíneas) e os parágrafos. Sem incisos pedidos ou sem incisos no texto: o artigo todo.
export function pickIncisos(text: string, ranges: { from: number; to: number }[]): string {
  if (!ranges.length) return text;
  const lines = text.split('\n');
  if (!lines.some((l) => INCISO_LINE.test(l))) return text;
  const kept: string[] = [];
  // Linha que não abre inciso nem parágrafo (alínea, continuação) segue o estado da anterior.
  let state: 'caput' | 'in' | 'out' | 'tail' = 'caput';
  for (const l of lines) {
    const inc = l.match(INCISO_LINE);
    if (inc) {
      const n = romanToInt(inc[1]!);
      state = ranges.some((r) => n >= r.from && n <= r.to) ? 'in' : 'out';
    } else if (PARAGRAPH_LINE.test(l)) state = 'tail';
    if (state === 'out') { if (kept[kept.length - 1] !== '[…]') kept.push('[…]'); continue; }
    kept.push(l);
  }
  return kept.join('\n');
}

const cut = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, Math.max(0, max - CUT_MARK.length - 1)).replace(/\s+\S*$/, '')}\n${CUT_MARK}`;

// Trechos de uma sessão: incisos citados primeiro; depois os curtos entram inteiros e a sobra se divide entre os longos.
export function lawExcerpts<T extends { label: string; text: string }>(articles: T[], context: string, budget = LAW_BUDGET): string[] {
  const texts = articles.map((a) => pickIncisos(a.text, citedIncisos(a.label, context)));
  const order = texts.map((t, i) => i).sort((a, b) => texts[a]!.length - texts[b]!.length);
  const out: string[] = new Array(texts.length);
  let left = budget;
  order.forEach((i, k) => {
    const share = Math.floor(left / (order.length - k));
    out[i] = cut(texts[i]!, share);
    left -= out[i]!.length;
  });
  return out;
}
