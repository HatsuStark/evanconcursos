import { describe, expect, it } from 'vitest';
import { bestSection, checkLesson, lessonChunks, lessonPlan, lessonPrompt, lessonSpeech, type LessonGuide } from './lesson.ts';

const guide = (over: Partial<LessonGuide> = {}): LessonGuide => ({
  titulo: 'Prazos processuais', introducao: 'Intro.', objetivos: ['Contar prazos'], perfil_banca: { banca: 'VUNESP' },
  secoes: [
    { titulo: 'Prazo em dobro', texto: 'A Defensoria Pública tem prazo em dobro, contado da intimação pessoal (art. 186).\nO Ministério Público também tem prazo em dobro (art. 180).', exemplos: [],
      casos: [{ apos: 1, tipo: 'na_pratica', enunciado: 'A defensora foi intimada. Quando começa o prazo?', opcoes: ['Da publicação', 'Da intimação pessoal'], correta: 1, explicacao: 'Conta da intimação pessoal.' }] },
    { titulo: 'Segredo de justiça', texto: 'Tramitam em segredo de justiça os processos de família e os que tratam de dados protegidos pela intimidade (art. 189).', exemplos: [] },
  ],
  quadros: [{ titulo: 'Quem tem prazo em dobro', colunas: ['Quem', 'Benefício'], linhas: [['Defensoria Pública', 'Prazo em dobro desde a intimação pessoal'], ['Ministério Público', 'Prazo em dobro']] }],
  legislacao: [], pontos_banca: ['Prazo em dobro da Defensoria.'], pegadinhas: ['Segredo de justiça em processos de família não depende de pedido.'], resumo: ['Dobro para Defensoria e MP.'],
  questoes: [{ enunciado: 'Sobre o prazo da Defensoria Pública, assinale a alternativa correta.', alternativas: ['Simples', 'Em dobro, da intimação pessoal'], gabarito: 'B', comentario: 'Art. 186.' }],
  perguntas: [{ pergunta: 'Quem pode consultar processo em segredo de justiça?', resposta: 'As partes e seus procuradores.' }],
  ...over,
});

describe('plano da aula falada', () => {
  it('abertura, uma parte por seção e fechamento no bloco do resumo', () => {
    const plan = lessonPlan(guide())!;
    expect(plan.map((p) => [p.key, p.kind])).toEqual([['intro', 'abertura'], ['s0', 'parte'], ['s1', 'parte'], ['resumo', 'fechamento']]);
  });
  it('questão, quadro e pegadinha vão para a parte do assunto deles; caso fica depois do parágrafo', () => {
    const [, s0, s1] = lessonPlan(guide())!;
    expect(s0!.material).toContain('Questão de prova');
    expect(s0!.material).toContain('Quadro "Quem tem prazo em dobro"');
    expect(s1!.material).toContain('Pegadinha: Segredo de justiça');
    expect(s1!.material).toContain('Pergunta de revisão');
    expect(s0!.material.indexOf('[Caso')).toBeGreaterThan(s0!.material.indexOf('art. 186'));
    expect(s0!.material.indexOf('[Caso')).toBeLessThan(s0!.material.indexOf('Ministério Público também'));
    expect(s0!.material).not.toContain('Simples');   // alternativa errada não vai para a IA
  });
  it('item sem assunto em comum vai para o fechamento', () => {
    expect(bestSection('Fotossíntese das plantas verdes', [new Set(['prazo']), new Set(['segredo'])])).toBe(-1);
    const plan = lessonPlan(guide({ pegadinhas: ['Fotossíntese das plantas verdes acontece na clorofila.'] }))!;
    expect(plan.at(-1)!.material).toContain('Fotossíntese');
  });
  it('sem seções (revisão curta) ou com seção sem texto, não há aula', () => {
    expect(lessonPlan(guide({ secoes: [] }))).toBeNull();
    expect(lessonPlan(guide({ secoes: [{ titulo: 'S', texto: '', exemplos: [] }] }))).toBeNull();
  });
  it('o leitor recebe as partes com a leitura por regras de reserva', () => {
    const s = lessonSpeech(guide())!;
    expect(s.map((x) => x.key)).toEqual(['intro', 's0', 's1', 'resumo']);
    expect(s.every((x) => x.chunks.length > 0)).toBe(true);
    expect(s[3]!.chunks.join(' ')).toContain('Pegadinhas');
  });
  it('prompt traz a banca, o tamanho e o material entre delimitadores', () => {
    const p = lessonPrompt(lessonPlan(guide())![1]!, 'VUNESP');
    expect(p).toContain('banca VUNESP');
    expect(p).toMatch(/Tamanho: entre \d+ e \d+ palavras/);
    expect(p).toContain('<<<MATERIAL>>>');
  });
});

describe('conferência da aula falada', () => {
  const part = lessonPlan(guide())![1]!;
  const long = (t: string) => `${t} ${'A regra vale para a Defensoria Pública e para o Ministério Público. '.repeat(40)}`;
  it('aceita números do material, também em romano e por extenso', () => {
    const c = checkLesson(long('O artigo 186 dá prazo em dobro. Conta da intimação pessoal.'), part);
    expect(c.issues).toEqual([]);
  });
  it('recusa número que não está no material', () => {
    expect(checkLesson(long('O prazo é de 45 dias pelo artigo 186.'), part).issues.join()).toContain('45');
    expect(checkLesson(long('O prazo é de quarenta e cinco dias.'), part).issues.join()).toContain('45');
  });
  it('quantidade sem unidade ("dois pontos") não é conferida', () => {
    expect(checkLesson(long('Guarde dois pontos e três ideias.'), part).issues).toEqual([]);
  });
  it('recusa fala de prova e aula curta', () => {
    expect(checkLesson(long('A alternativa B está certa e o gabarito confirma.'), part).issues.join()).toContain('proibidas');
    expect(checkLesson('Curto.', part).issues.join()).toContain('curto demais');
  });
  it('"prestação alternativa" é conteúdo, não fala de prova', () => {
    expect(checkLesson(long('Ele precisa cumprir a prestação alternativa.'), part).issues).toEqual([]);
  });
  it('limpa marcação e devolve trechos por parágrafo', () => {
    expect(checkLesson('**Olá** [nota]\n\n\nSegundo.', part).text).toBe('Olá \nSegundo.');
    expect(lessonChunks('Primeiro parágrafo.\nSegundo, com art. 5º.')).toEqual(['Primeiro parágrafo.', 'Segundo, com artigo 5º.']);
  });
});
