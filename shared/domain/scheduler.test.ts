import { describe, expect, it } from 'vitest';
import {
  apportion, apportionWithFloors, generateSchedule, horizonShares, interleave, practiceGoal, PRACTICE_GOAL, PRACTICE_MINUTES, splitDay, splitTopics, subjectDemand, theoryGoal, topicKeyword, WEAK_MARK,
  type Block, type ScheduleConfig, type ScheduleInput, type Week,
} from './scheduler.ts';

describe('utilitários', () => {
  it('apportion: proporcional, mínimo 1, soma exata', () => {
    expect(apportion([3, 1], 8)).toEqual([6, 2]);
    expect(apportion([5, 1, 1], 3)).toEqual([1, 1, 1]);
    expect(apportion([2, 3, 5], 17).reduce((a, b) => a + b, 0)).toBe(17);
    expect(() => apportion([1, 1, 1], 2)).toThrow(/menos dias/);
  });
  it('apportionWithFloors: garante o mínimo de cada um e soma exata', () => {
    const r = apportionWithFloors([10, 1], [2, 6], 20);
    expect(r.reduce((a, b) => a + b, 0)).toBe(20);
    expect(r[1]).toBeGreaterThanOrEqual(6);
    expect(apportionWithFloors([1, 1], [50, 50], 10).reduce((a, b) => a + b, 0)).toBe(10); // mínimos maiores que o total
  });
  it('interleave: respeita as contagens', () => {
    const seq = interleave([3, 1, 1]);
    expect(seq).toHaveLength(5);
    expect(seq.filter((x) => x === 0)).toHaveLength(3);
  });
  it('splitDay: blocos de 1 h a 1h30, até 3, somando o dia', () => {
    expect(splitDay(60)).toEqual([60]);
    expect(splitDay(120)).toEqual([60, 60]);
    expect(splitDay(180)).toEqual([90, 90]);
    expect(splitDay(240)).toEqual([80, 80, 80]);
    expect(splitDay(600)).toHaveLength(3);
    for (const m of [65, 95, 155, 205]) expect(splitDay(m).reduce((a, b) => a + b, 0)).toBe(m);
    expect(splitDay(120, 20)).toEqual([50, 50]); // lei seca sai dos blocos, que continuam dois
  });
  it('demanda: mais pontos e menos domínio pedem mais tempo; prazo curto pede mais questões', () => {
    expect(subjectDemand({ weight: 3, level: 0, topics: [], questions: 30 })).toBeGreaterThan(subjectDemand({ weight: 3, level: 0, topics: [], questions: 10 }));
    expect(subjectDemand({ weight: 3, level: 0, topics: [], questions: 10 })).toBeGreaterThan(subjectDemand({ weight: 3, level: 3, topics: [], questions: 10 }));
    expect(subjectDemand({ weight: 3, level: 1, topics: [], minPct: 50 })).toBeGreaterThan(subjectDemand({ weight: 3, level: 1, topics: [] }));
    expect(horizonShares(6).reinforce).toBeGreaterThan(horizonShares(20).reinforce);
    expect(horizonShares(20, true)).toEqual({ final: 0, reinforce: 0, simuladoEvery: 0 });
  });
  it('splitTopics e topicKeyword', () => {
    expect(splitTopics('1. Inquérito policial. 2. Ação penal: espécies. 3 – Prisão em flagrante; Liberdade provisória'))
      .toEqual(['Inquérito policial', 'Ação penal: espécies', 'Prisão em flagrante', 'Liberdade provisória']);
    expect(splitTopics('Lei 8.112/90 e alterações\nNoções de informática')).toEqual(['Lei 8.112/90 e alterações', 'Noções de informática']);
    expect(topicKeyword('Noções de direito constitucional: princípios')).toBe('direito constitucional');
  });
});

describe('generateSchedule', () => {
  const plan: ScheduleInput = {
    startDate: '2026-11-04', examDate: '2027-05-16',
    subjects: [{ name: 'Direito Penal', core: true }, { name: 'Processo Penal', core: true }, { name: 'Português', core: false }, { name: 'Informática', core: false }],
  };
  const dpTopics = splitTopics('1. Aplicação da lei penal. 2. Crime: conceito e classificação. 3. Tipicidade. 4. Ilicitude. 5. Culpabilidade. 6. Crimes contra a pessoa. 7. Crimes contra o patrimônio. 8. Crimes contra a administração pública');
  const cfg: ScheduleConfig = {
    hours: [2, 2, 2, 2, 2, 4, 0], weeklyReview: true,
    subjects: {
      'Direito Penal': { weight: 5, level: 0, topics: dpTopics, questions: 20 },
      'Processo Penal': { weight: 5, level: 1, topics: ['Inquérito policial', 'Ação penal', 'Prisões', 'Provas'], questions: 15 },
      'Português': { weight: 3, level: 2, topics: [], questions: 15 },
      'Informática': { weight: 1, level: 3, topics: ['Windows', 'Word', 'Excel'], questions: 5 },
    },
  };
  const r = generateSchedule(plan, cfg), days = r.weeks.flatMap((w) => w.days);
  const blocks = days.flatMap((d) => d.blocks), theory = blocks.filter((b) => b.kind === 'theory');
  const count = (n: string) => theory.filter((b) => b.subject === n).length;
  const studyDays = days.filter((d) => d.kind === 'study');

  it('calendário: semanas a partir da segunda, prova e véspera', () => {
    expect(r.startDate).toBe('2026-11-02');
    expect(days.length % 7).toBe(0);
    const examIdx = days.findIndex((d) => d.kind === 'exam');
    expect(examIdx % 7).toBe(6); // 16/05/2027 é domingo
    expect(days[examIdx - 1]!.kind).toBe('eve');
    expect(days.slice(0, 2).every((d) => d.hours === 0)).toBe(true);
    expect(days.every((d, i) => i % 7 !== 6 || d.hours === 0)).toBe(true);
  });
  it('dia com 2 ou 3 blocos de matérias diferentes, que somam as horas do dia', () => {
    // O dia da revisão semanal pode ser todo dela (com as questões da semana).
    const normal = studyDays.filter((d) => !d.light && !(d.blocks.length === 1 && d.blocks[0]!.kind === 'weekly_review'));
    expect(normal.every((d) => d.blocks.length >= 2)).toBe(true);
    for (const d of studyDays) {
      const subjects = d.blocks.filter((b) => b.kind !== 'lei_seca').map((b) => b.subject);
      expect(new Set(subjects).size, d.blocks.map((b) => b.subject).join(',')).toBe(subjects.length);
      expect(d.blocks.reduce((a, b) => a + b.minutes, 0)).toBe(Math.round(d.hours * 60));
    }
  });
  it('alterna específica e básica no mesmo dia sempre que há bloco de básica', () => {
    const core = new Set(['Direito Penal', 'Processo Penal']), multi = studyDays.filter((d) => d.blocks.length >= 2);
    const mixed = multi.filter((d) => new Set(d.blocks.map((b) => core.has(b.subject))).size === 2).length;
    const basic = multi.flatMap((d) => d.blocks).filter((b) => !core.has(b.subject)).length;
    expect(mixed).toBeGreaterThan(Math.min(multi.length, basic) * 0.85);
  });
  it('tempo pelos pontos e pelo nível; ordem dos tópicos mantida; todo tópico coberto', () => {
    expect(count('Direito Penal')).toBeGreaterThan(count('Português'));
    expect(count('Português')).toBeGreaterThan(count('Informática'));
    const dp = theory.filter((b) => b.subject === 'Direito Penal').map((b) => b.text);
    expect(dp.findIndex((t) => t.includes('Tipicidade'))).toBeLessThan(dp.findIndex((t) => t.includes('patrimônio')));
    for (const [name, s] of Object.entries(cfg.subjects))
      for (const t of s.topics) expect(theory.some((b) => b.subject === name && b.text.includes(t)), `${name}: ${t}`).toBe(true);
  });
  it('questões desde o início: teoria com meta de questões; reforço a partir da 3ª semana', () => {
    expect(theory.every((b) => b.goal >= 5)).toBe(true);
    const firstReinforce = r.weeks.findIndex((w) => w.days.some((d) => d.blocks.some((b) => b.kind === 'consolidation')));
    expect(firstReinforce).toBeGreaterThanOrEqual(2);
    expect(blocks.filter((b) => b.kind === 'consolidation').every((b) => b.keyword === WEAK_MARK && b.goal > 0)).toBe(true);
  });
  it('meta de questões da teoria cresce ao longo do plano (5–10, 10–20, 15–30)', () => {
    const goals = theory.map((b) => b.goal), third = Math.floor(goals.length / 3);
    const avg = (l: number[]) => l.reduce((a, b) => a + b, 0) / l.length;
    expect(goals.slice(0, third).every((g) => g >= 5 && g <= 10)).toBe(true);
    // A fase vem dos dias, não dos blocos: dia longo no começo (3 blocos) puxa o terço final dos blocos um pouco para trás.
    expect(goals.slice(-Math.floor(goals.length / 4)).every((g) => g >= 15 && g <= 30)).toBe(true);
    expect(avg(goals.slice(-third))).toBeGreaterThan(avg(goals.slice(third, -third)));
    expect(avg(goals.slice(third, -third))).toBeGreaterThan(avg(goals.slice(0, third)));
    expect([theoryGoal(75), theoryGoal(75, 0.5), theoryGoal(75, 0.9)]).toEqual([6, 15, 25]);
  });
  it('reta final: pente-fino abre o dia, sem teoria nova, com poucas questões', () => {
    const finalDays = studyDays.filter((d) => d.blocks.some((b) => b.kind === 'final_review' || b.kind === 'pente_fino'));
    expect(finalDays.length).toBeGreaterThan(0);
    expect(finalDays.some((d) => d.blocks.some((b) => b.kind === 'theory'))).toBe(false);
    for (const d of finalDays.filter((x) => x.blocks.filter((b) => b.kind !== 'lei_seca' && b.kind !== 'weekly_review').length > 1)) {
      expect(d.blocks.find((b) => b.kind !== 'lei_seca' && b.kind !== 'weekly_review')!.kind).toBe('pente_fino');
    }
    const pente = blocks.filter((b) => b.kind === 'pente_fino');
    expect(pente.length).toBeGreaterThan(0);
    expect(pente.every((b) => b.subject && b.goal >= 5 && b.goal <= 10)).toBe(true);
  });
  it('simulado só depois de ~70% da teoria, periódicos depois e semanais na reta final', () => {
    const weeksWith = r.weeks.map((w, i) => (w.days.some((d) => d.kind === 'simulado') ? i : -1)).filter((i) => i >= 0);
    const theoryIn = (ws: Week[]) => ws.flatMap((w) => w.days.flatMap((d) => d.blocks)).filter((b) => b.kind === 'theory').length;
    const before = theoryIn(r.weeks.slice(0, weeksWith[0])) / theoryIn(r.weeks);
    expect(before).toBeGreaterThanOrEqual(0.65);
    expect(weeksWith[0]).toBeGreaterThan(1);
    expect(weeksWith.length).toBeGreaterThanOrEqual(3);
    expect(weeksWith[1]! - weeksWith[0]!).toBeLessThanOrEqual(3);
    const finalWeeks = r.weeks.map((w, i) => (w.days.some((d) => d.blocks.some((b) => b.kind === 'final_review')) ? i : -1)).filter((i) => i >= 0);
    expect(finalWeeks.length).toBeGreaterThan(0);
    for (const w of finalWeeks.slice(0, -1)) expect(weeksWith).toContain(w);
  });
  it('semana leve a cada 5, com menos horas', () => {
    const light = r.weeks.filter((w) => w.days.some((d) => d.light));
    expect(light.length).toBeGreaterThan(0);
    expect(light[0]!.title).toMatch(/semana leve/);
    const d = light[0]!.days.find((x) => x.kind === 'study')!;
    expect(d.hours).toBeLessThan(2);
  });
  it('dia curto vira questões e revisão, sem teoria nova', () => {
    const short = generateSchedule(plan, { ...cfg, hours: [2, 2, 2, 2, 0.75, 4, 0] });
    const fri = short.weeks.flatMap((w) => w.days.filter((d, i) => i === 4 && d.kind === 'study' && !d.blocks.some((b) => b.kind === 'final_review' || b.kind === 'pente_fino')));
    expect(fri.length).toBeGreaterThan(0);
    expect(fri.every((d) => d.blocks.length === 1 && d.blocks[0]!.kind === 'consolidation')).toBe(true);
  });
  it('prazo curto: mais reforço e menos teoria em proporção', () => {
    const near = generateSchedule({ ...plan, examDate: '2026-12-20' }, cfg).summary;
    expect(near.consol / (near.theory + near.consol)).toBeGreaterThan(r.summary.consol / (r.summary.theory + r.summary.consol));
  });
  it('lei seca: relê no dia seguinte e na semana seguinte as sessões que citam lei, abrindo o dia', () => {
    const law = generateSchedule(plan, { ...cfg, lawReading: true, subjects: { ...cfg.subjects, 'Direito Penal': { ...cfg.subjects['Direito Penal']!, lawItems: dpTopics.map((_, i) => i >= 5) } } });
    const ds = law.weeks.flatMap((w) => w.days);
    const reads = ds.flatMap((d, i) => d.blocks.filter((b) => b.kind === 'lei_seca').map((b) => ({ b, i })));
    expect(reads.length).toBeGreaterThan(0);
    for (const { b, i } of reads) {
      expect(b.subject).toBe('Direito Penal');
      expect(b.item).toBeGreaterThanOrEqual(5);
      expect(ds[i]!.blocks[0]).toBe(b);
      const studiedAt = ds.findIndex((d) => d.blocks.some((x: Block) => x.kind === 'theory' && x.subject === 'Direito Penal' && x.item === b.item));
      expect(studiedAt).toBeLessThan(i);
    }
    // Sem sessão com lei, nada de lei seca e nenhuma hora perdida.
    const none = generateSchedule(plan, { ...cfg, lawReading: true });
    expect(none.summary.lawReading).toBe(0);
    for (const d of none.weeks.flatMap((w) => w.days)) expect(d.blocks.reduce((a, b) => a + b.minutes, 0)).toBe(d.kind === 'study' ? Math.round(d.hours * 60) : 0);
  });
  it('determinístico e com erros claros', () => {
    expect(generateSchedule(plan, cfg).weeks).toEqual(r.weeks);
    expect(() => generateSchedule({ ...plan, examDate: '' }, cfg)).toThrow(/data da prova/);
    expect(() => generateSchedule({ ...plan, examDate: '2026-11-06' }, cfg)).toThrow(/Pouco tempo/);
    expect(() => generateSchedule(plan, { ...cfg, hours: [0, 0, 0, 0, 0, 0, 0] })).toThrow(/horas/);
  });
});

describe('questões da semana na revisão semanal', () => {
  const plan: ScheduleInput = {
    startDate: '2026-11-04', examDate: '2027-05-16',
    subjects: [{ name: 'Direito Penal', core: true }, { name: 'Processo Penal', core: true }, { name: 'Português', core: false }],
  };
  const cfg = (topicCount: number): ScheduleConfig => ({
    hours: [2, 2, 2, 2, 2, 4, 0], weeklyReview: true,
    subjects: Object.fromEntries(plan.subjects.map((s) => [s.name, { weight: 3, level: 1, topics: [], topicCount }])),
  });
  const reviews = (topicCount: number, input = plan) => generateSchedule(input, cfg(topicCount)).weeks.flatMap((w) => w.days)
    .flatMap((d) => d.blocks.filter((b) => b.kind === 'weekly_review').map((b) => ({ b, final: d.blocks.some((x) => x.kind === 'pente_fino' || x.kind === 'final_review') })));

  it('meta pelo tempo da tarefa: o que passa da parte da revisão, até 30', () => {
    expect(practiceGoal(180)).toBe(PRACTICE_GOAL);
    expect(practiceGoal(120)).toBe(23);
    expect(practiceGoal(60)).toBe(5);
    expect(practiceGoal(45)).toBe(0);
  });
  it('com folga, o bloco da revisão ganha 1h30 e a meta de 30 questões, fora da reta final', () => {
    const list = reviews(8);
    expect(list.length).toBeGreaterThan(0);
    for (const { b, final } of list) {
      if (final) { expect(b.goal).toBe(0); continue; }
      // Dia de 2 h fica todo para a revisão, com meta menor; nos maiores, 1h30 a mais e 30 questões.
      expect(b.goal).toBe(practiceGoal(b.minutes));
      if (b.minutes >= PRACTICE_MINUTES + 90) expect(b.goal).toBe(PRACTICE_GOAL);
      expect(b.goal).toBeGreaterThan(0);
    }
  });
  it('sem folga (a teoria não cobriria o edital), a revisão fica como era, sem questões', () => {
    const short = { ...plan, examDate: '2027-01-31' };
    const list = reviews(200, short);
    expect(list.length).toBeGreaterThan(0);
    for (const { b } of list) { expect(b.goal).toBe(0); expect(b.minutes).toBeLessThanOrEqual(90); }
  });
});

describe('conteúdo apertado e 1ª volta escolhida', () => {
  const subjects = ['Civil', 'Penal', 'Português', 'Constitucional'].map((name, i) => ({ name, core: i !== 2 }));
  const cfgOf = (topicCount: number): ScheduleConfig => ({
    hours: [3, 3, 3, 3, 3, 3, 0], weeklyReview: true,
    subjects: Object.fromEntries(subjects.map((s) => [s.name, { weight: 3, level: 1, topics: [], topicCount, questions: 20 }])),
  });
  const blocksOf = (r: ReturnType<typeof generateSchedule>) => r.weeks.flatMap((w) => w.days.flatMap((d) => d.blocks));
  const input: ScheduleInput = { startDate: '2027-01-04', examDate: '2027-03-07', subjects };

  it('edital grande em prazo curto: reforço e reta final encolhem e a teoria cresce', () => {
    const loose = generateSchedule(input, cfgOf(3)), tight = generateSchedule(input, cfgOf(60));
    expect(loose.summary.tight).toBeUndefined();
    expect(tight.summary.tight).toBe(true);
    expect(tight.summary.theory).toBeGreaterThan(loose.summary.theory);
    expect(tight.summary.consol).toBeLessThan(loose.summary.consol);
    expect(tight.summary.final).toBeLessThanOrEqual(loose.summary.final);
  });

  it('1ª volta de 30 dias: teoria só até ela; depois, questões da matéria toda até a reta final', () => {
    const r = generateSchedule({ ...input, firstPassDays: 30 }, cfgOf(20));
    const cut = '2027-02-03';
    expect(r.summary.passEnd! < cut).toBe(true);
    const days = r.weeks.flatMap((w) => w.days).map((d, i) => ({ d, date: new Date(2027, 0, 4 + i) }));
    const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    for (const { d, date } of days) for (const b of d.blocks) {
      if (b.kind === 'theory') expect(iso(date) < cut).toBe(true);
    }
    const whole = blocksOf(r).filter((b) => b.whole);
    expect(whole.length).toBe(r.summary.whole);
    expect(whole.length).toBeGreaterThan(10);
    for (const b of whole) {
      expect(b.kind).toBe('consolidation');
      expect(b.text).toMatch(/questões da matéria toda/);
      expect(b.goal).toBeGreaterThanOrEqual(20);
    }
  });

  it('1ª volta escolhida comprime a teoria em relação ao plano automático', () => {
    const auto = generateSchedule(input, cfgOf(20)), pass = generateSchedule({ ...input, firstPassDays: 30 }, cfgOf(20));
    expect(pass.summary.theory).toBeLessThan(auto.summary.theory);
    expect(auto.summary.whole).toBeUndefined();
    expect(pass.summary.passEnd).toBeDefined();
  });

  it('1ª volta sem dia de estudo é recusada', () => {
    expect(() => generateSchedule({ ...input, firstPassDays: 0.5 }, cfgOf(5))).toThrow();
  });
});
