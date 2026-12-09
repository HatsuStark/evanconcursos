import { describe, expect, it } from 'vitest';
import { pickPracticeTheme, themeWeight, type PracticeTheme } from './weekly-practice.ts';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const theme = (id: string, daysAgo: number, attempts = 0, correct = 0): PracticeTheme => ({ id, doneAt: new Date(NOW - daysAgo * 86_400_000).toISOString(), attempts, correct });
// Gerador previsível para contar a mistura.
const seq = (seed: number) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

describe('questões da semana: tema de cada questão', () => {
  it('sem tema estudado, nada', () => {
    expect(pickPracticeTheme([], NOW)).toBeNull();
  });
  it('temas da semana em cerca de 70% das vezes', () => {
    const themes = [theme('a', 1), theme('b', 3), theme('c', 20), theme('d', 40)];
    const rand = seq(7);
    let recent = 0;
    for (let i = 0; i < 2000; i++) if (['a', 'b'].includes(pickPracticeTheme(themes, NOW, [], rand)!)) recent++;
    expect(recent / 2000).toBeGreaterThan(0.65);
    expect(recent / 2000).toBeLessThan(0.75);
  });
  it('só temas antigos ou só da semana: usa o que houver', () => {
    expect(pickPracticeTheme([theme('x', 30)], NOW)).toBe('x');
    expect(pickPracticeTheme([theme('y', 2)], NOW)).toBe('y');
  });
  it('tema em que erra mais pesa mais', () => {
    expect(themeWeight(theme('e', 1, 10, 1))).toBeGreaterThan(themeWeight(theme('f', 1, 10, 9)));
    const themes = [theme('fraco', 1, 10, 2), theme('forte', 1, 10, 10)];
    const rand = seq(11);
    let weak = 0;
    for (let i = 0; i < 2000; i++) if (pickPracticeTheme(themes, NOW, [], rand) === 'fraco') weak++;
    expect(weak / 2000).toBeGreaterThan(0.6);
  });
  it('não repete o tema da questão anterior, havendo outro', () => {
    const themes = [theme('a', 1), theme('b', 1)];
    for (let i = 0; i < 50; i++) expect(pickPracticeTheme(themes, NOW, ['a'])).toBe('b');
    expect(pickPracticeTheme([theme('a', 1)], NOW, ['a'])).toBe('a');
  });
});

describe('reforço e fase de questões: cobrança da banca', () => {
  it('tema muito cobrado pesa mais que o pouco cobrado com o mesmo desempenho', () => {
    const t = (incidence: number): PracticeTheme => ({ ...theme('x', 30, 10, 5), incidence });
    expect(themeWeight(t(3))).toBeCloseTo(themeWeight(theme('x', 30, 10, 5)) * 1.5);
    expect(themeWeight(t(1))).toBeCloseTo(themeWeight(theme('x', 30, 10, 5)) * 0.5);
  });
});
