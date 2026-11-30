import { describe, expect, it } from 'vitest';
import { citedIncisos, CUT_MARK, lawExcerpts, pickIncisos, romanToInt } from './excerpt.ts';

const ROMANS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
const toRoman = (n: number): string => (n >= 50 ? 'L' + toRoman(n - 50) : n >= 40 ? 'XL' + toRoman(n - 40) : n >= 10 ? 'X' + toRoman(n - 10) : n ? ROMANS[n - 1]! : '');
// Art. 5º de mentira: caput, 78 incisos longos (com alíneas no XXVIII) e quatro parágrafos.
const art5 = ['Art. 5º Todos são iguais perante a lei, sem distinção de qualquer natureza:',
  ...Array.from({ length: 78 }, (_, i) => `${toRoman(i + 1)} - texto do inciso ${i + 1} ${'x'.repeat(300)};${i + 1 === 28 ? '\na) alínea do 28;\nb) outra alínea do 28;' : ''}`),
  '§ 1º As normas definidoras dos direitos e garantias fundamentais têm aplicação imediata.',
  '§ 2º Os direitos e garantias expressos nesta Constituição não excluem outros.',
].join('\n');

describe('trechos de artigos longos', () => {
  it('converte romanos', () => {
    expect([romanToInt('IX'), romanToInt('XXXVI'), romanToInt('LXXVIII'), romanToInt('XLIX')]).toEqual([9, 36, 78, 49]);
    expect(toRoman(78)).toBe('LXXVIII');
  });

  it('acha os incisos citados para o artigo', () => {
    const t = 'Direitos e garantias fundamentais II: CF, art. 5º, incisos XXXVI a LXXVIII';
    expect(citedIncisos('5', t)).toEqual([{ from: 36, to: 78 }]);
    expect(citedIncisos('5', 'CF, art. 5º, XI e LXVIII; art. 6º')).toEqual([{ from: 11, to: 11 }, { from: 68, to: 68 }]);
    expect(citedIncisos('5', 'CF, art. 5º da Constituição')).toEqual([]);
    expect(citedIncisos('5', 'art. 50, incisos I a III')).toEqual([]);
    expect(citedIncisos('6', t)).toEqual([]);
  });

  it('fica com caput, incisos pedidos (com alíneas) e parágrafos', () => {
    const out = pickIncisos(art5, [{ from: 28, to: 28 }, { from: 77, to: 78 }]);
    expect(out.split('\n')[0]).toMatch(/^Art\. 5º/);
    expect(out).toContain('a) alínea do 28;');
    expect(out).toContain('LXXVIII - texto do inciso 78');
    expect(out).not.toContain('inciso 27 ');
    expect(out).not.toContain('inciso 36 ');
    expect(out).toContain('§ 2º');
    expect(out.split('\n').filter((l) => l === '[…]')).toHaveLength(2);
  });

  it('sessão do art. 5º, XXXVI a LXXVIII leva até o último inciso, sem corte', () => {
    const [text] = lawExcerpts([{ label: '5', text: art5 }], 'CF, art. 5º, incisos XXXVI a LXXVIII');
    expect(text).toContain('XXXVI - texto do inciso 36');
    expect(text).toContain('LXXVIII - texto do inciso 78');
    expect(text).not.toContain('IX - texto do inciso 9 ');
    expect(text).not.toContain(CUT_MARK);
  });

  it('artigos curtos inteiros; o longo leva a sobra e o corte fica marcado', () => {
    const short = { label: '6', text: 'Art. 6º São direitos sociais a educação, a saúde.' };
    const texts = lawExcerpts([{ label: '5', text: art5 }, short], 'CF, arts. 5º e 6º', 5000);
    expect(texts[1]).toBe(short.text);
    expect(texts[0]!.length).toBeLessThanOrEqual(5000 - short.text.length);
    expect(texts[0]).toContain(CUT_MARK);
  });
});
