// Questões da semana (etapa da revisão semanal): de qual tema estudado sai cada questão. Os temas da semana (teoria
// concluída nos últimos 7 dias) vêm em 70% das vezes e os mais antigos no resto; dentro de cada grupo, o tema em que o
// estudante acerta menos pesa mais. O tema da questão anterior não repete (havendo outro), para misturar de verdade.
import { DAY_MS } from './dates.ts';

export const RECENT_DAYS = 7, RECENT_SHARE = 0.7;

// id: sessão de estudo (a de origem, no aprofundamento); doneAt: quando a teoria foi concluída (a mais recente);
// attempts/correct: questões respondidas no tema; incidence: quanto a banca cobra (1 a 3; nos blocos de reforço e na fase
// de questões da matéria toda).
export interface PracticeTheme { id: string; doneAt: string; attempts: number; correct: number; incidence?: number }

// Peso pelo desempenho: de 0,5 (acerta tudo) a 1,5 (erra tudo); tema sem questões, 1. Com a cobrança, o muito cobrado vale
// 1,5 vez o médio e o pouco cobrado, metade.
export const themeWeight = (t: PracticeTheme) => (1.5 - (t.correct + 1) / (t.attempts + 2)) * ((t.incidence ?? 2) / 2);

export function pickPracticeTheme(themes: PracticeTheme[], now: number, avoid: string[] = [], rand: () => number = Math.random): string | null {
  if (!themes.length) return null;
  // O que evitar só sai da lista se sobrar algum tema.
  const open = themes.filter((t) => !avoid.includes(t.id));
  const list = open.length ? open : themes;
  const recent = list.filter((t) => now - new Date(t.doneAt).getTime() <= RECENT_DAYS * DAY_MS);
  const older = list.filter((t) => !recent.includes(t));
  const group = !recent.length ? older : !older.length ? recent : rand() < RECENT_SHARE ? recent : older;
  const total = group.reduce((a, t) => a + themeWeight(t), 0);
  let r = rand() * total;
  for (const t of group) { r -= themeWeight(t); if (r < 0) return t.id; }
  return group[group.length - 1]!.id;
}
