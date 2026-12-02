import { describe, expect, it } from 'vitest';
import { LETTERS, type TutorQuestion } from '../domain/tutor.ts';
import { applyVerdicts, cleanConcepts, cleanExample, cleanScheme, cleanQuestions, lessonUsable, listsOptions, shuffleOptions, tutorCacheKey, tutorQuestionsPrompt } from './tutor.ts';

const concepts = [{ id: 'c1', nome: 'Legalidade', essencial: '', explicacao: '', outro_jeito: '', base: '' }];
const q = (id: string, extra: Partial<TutorQuestion> = {}): TutorQuestion => ({
  id, etapa: 'construcao', conceito: 'c1', estilo: 'conceito', formato: 'multipla', enunciado: `Pergunta ${id} sobre um assunto qualquer distinto`,
  alternativas: ['A) um', 'B) dois', 'C) três', 'D) quatro'], gabarito: 'b', aceitas: ['x'], dica: '', explicacao: 'porque sim', erros: ['e1', '', 'e3'], ...extra,
});
const provided = [{ lawKey: 'CF', label: '37', num: 37, suffix: '' }];

describe('cleanQuestions', () => {
  it('corrige a forma: letras nas alternativas, gabarito, erros e aceitas', () => {
    const { kept } = cleanQuestions([q('k1')], { concepts, provided, subject: 'Direito Administrativo' });
    const k = kept[0]!;
    expect([...k.alternativas].sort()).toEqual(['dois', 'quatro', 'três', 'um']);
    expect(k.aceitas).toEqual([]);
    // Embaralhadas: o gabarito e os "erros" acompanham cada alternativa.
    expect(k.alternativas[LETTERS.indexOf(k.gabarito)]).toBe('dois');
    expect(k.erros[k.alternativas.indexOf('um')]).toBe('e1');
    expect(k.erros[k.alternativas.indexOf('dois')]).toBe('');
  });
  it('espalha o gabarito entre as letras', () => {
    const letters = new Set(Array.from({ length: 30 }, (_, i) => shuffleOptions({ id: `q${i}`, enunciado: `e${i}`, alternativas: ['a', 'b', 'c', 'd', 'e'], gabarito: 'B', erros: [] }).gabarito));
    expect(letters.size).toBeGreaterThanOrEqual(4);
  });
  it('descarta estrutura inválida, conceito desconhecido e repetidas', () => {
    const { kept, dropped } = cleanQuestions([
      q('k1'), q('k2', { gabarito: 'F' }), q('k3', { conceito: 'c9' }), q('k4', { enunciado: 'Pergunta k1 sobre um assunto qualquer distinto' }),
      q('k5', { formato: 'lacuna', enunciado: 'Sem espaço', alternativas: [], gabarito: 'x' }),
      q('k6', { formato: 'certo_errado', alternativas: [], gabarito: 'Certo', enunciado: 'Outra afirmação totalmente nova aqui' }),
    ], { concepts, provided, subject: 'Direito Administrativo' });
    expect(kept.map((x) => x.id)).toEqual(['k1', 'k6']);
    expect(kept[1]!.gabarito).toBe('C');
    expect(dropped.map((d) => d.id)).toEqual(['k2', 'k3', 'k4', 'k5']);
  });
  it('descarta pergunta que fala em termo destacado sem marcar', () => {
    const { kept, dropped } = cleanQuestions([
      q('k1', { enunciado: 'No trecho "este e aquele", os pronomes destacados retomam quem?' }),
      q('k2', { enunciado: 'No trecho, os pronomes **este** e **aquele** destacados retomam quem?' }),
    ], { concepts, provided, subject: 'Português' });
    expect(dropped).toMatchObject([{ id: 'k1', motivo: 'destaque sem marcação' }]);
    expect(kept.map((x) => x.id)).toEqual(['k2']);
  });
  it('descarta pergunta que cita artigo fora das fontes', () => {
    const { kept, dropped } = cleanQuestions([q('k1', { explicacao: 'Conforme o art. 5º da CF.' }), q('k2', { enunciado: 'Segundo o art. 37 da CF, algo novo', explicacao: 'CF, art. 37.' })], { concepts, provided, subject: 'Direito Constitucional' });
    expect(dropped[0]).toMatchObject({ id: 'k1' });
    expect(kept.map((x) => x.id)).toEqual(['k2']);
  });
});

describe('exemplo resolvido', () => {
  const ex = { conceito: 'c1', caso: 'Um servidor praticou o ato.', passos: [{ pergunta: 'Quem?', resposta: 'O servidor.' }, { pergunta: 'Pode?', resposta: 'Sim, CF, art. 37.' }], conclusao: 'Válido.' };
  it('aceita exemplo completo e corrige conceito desconhecido', () => {
    expect(cleanExample(ex, { concepts, provided, subject: 'Direito Administrativo' })).toMatchObject({ conceito: 'c1' });
    expect(cleanExample({ ...ex, conceito: 'c9' }, { concepts, provided, subject: 'Direito Administrativo' })?.conceito).toBe('c1');
  });
  it('descarta exemplo incompleto ou com citação fora das fontes', () => {
    expect(cleanExample({ ...ex, passos: ex.passos.slice(0, 1) }, { concepts, provided, subject: 'Direito Administrativo' })).toBeNull();
    expect(cleanExample({ ...ex, conclusao: 'Válido pelo art. 5º da CF.' }, { concepts, provided, subject: 'Direito Administrativo' })).toBeNull();
    expect(cleanExample(null, { concepts, provided, subject: 'x' })).toBeNull();
  });
});

describe('aula', () => {
  it('reprovadas pelo revisor saem', () => {
    expect(applyVerdicts([q('a'), q('b')], { avaliacoes: [{ id: 'a', aprovada: false, motivo: 'x', relembrar_ruim: false }] }).map((x) => x.id)).toEqual(['b']);
    expect(applyVerdicts([q('a')], null)).toHaveLength(1);
  });
  it('resumo errado ou que aponta a resposta sai, a pergunta fica', () => {
    const out = applyVerdicts([q('a', { relembrar: 'regra A' }), q('b', { relembrar: 'regra B' })],
      { avaliacoes: [{ id: 'a', aprovada: true, motivo: '', relembrar_ruim: true }, { id: 'b', aprovada: true, motivo: '', relembrar_ruim: false }] });
    expect(out.map((x) => [x.id, x.relembrar])).toEqual([['a', ''], ['b', 'regra B']]);
  });
  it('aula sem construção não serve', () => {
    expect(lessonUsable({ conceitos: [...concepts, { ...concepts[0]!, id: 'c2' }], questoes: [q('k1')] })).toBe(false);
    expect(lessonUsable({ conceitos: [...concepts, { ...concepts[0]!, id: 'c2' }], questoes: [q('k1'), q('k2')] })).toBe(true);
  });
  it('chave estável e sensível às fontes', () => {
    const base = { banca: 'FGV', subject: 'Português', title: 'Crase (parte 1 de 2)', topics: ['b', 'a'], law: [] };
    expect(tutorCacheKey(base)).toBe(tutorCacheKey({ ...base, topics: ['a', 'b'], title: 'Crase' }));
    expect(tutorCacheKey(base)).not.toBe(tutorCacheKey({ ...base, law: [{ ref: 'CF, art. 1', text: 'x' }] }));
  });
  it('prompt da prática pede as etapas certas', () => {
    const p = tutorQuestionsPrompt({ banca: 'Cebraspe', cargo: '', subject: 'S', title: 'T', topics: [], law: [], format: 'certo ou errado' }, { titulo: 'T', conceitos: concepts }, 'pratica');
    expect(p).toContain('fixacao');
    expect(p).not.toContain('diagnostico:');
    expect(p).toContain('é o formato da banca');
  });
});

describe('esquema e mnemônico do conceito', () => {
  const cmp = { tipo: 'comparacao', titulo: 'Anulação x revogação', colunas: ['Aspecto', 'Anulação', 'Revogação'], linhas: [['Motivo', 'ilegalidade', 'conveniência'], ['Efeitos', 'ex tunc', 'ex nunc', 'sobra'], ['', 'sem aspecto', 'x']], itens: [] };
  it('acerta as linhas da comparação às colunas e descarta linha sem aspecto', () => {
    expect(cleanScheme(cmp)?.linhas).toEqual([['Motivo', 'ilegalidade', 'conveniência'], ['Efeitos', 'ex tunc', 'ex nunc']]);
  });
  it('descarta esquema incompleto ou "nenhum"', () => {
    expect(cleanScheme({ ...cmp, linhas: [['Motivo', 'a', 'b']] })).toBeNull();
    expect(cleanScheme({ ...cmp, colunas: ['Aspecto', 'Só um'] })).toBeNull();
    expect(cleanScheme({ tipo: 'passos', titulo: '', colunas: [], linhas: [], itens: ['a', 'b'] })).toBeNull();
    expect(cleanScheme({ tipo: 'nenhum', titulo: '', colunas: [], linhas: [], itens: [] })).toBeNull();
    expect(cleanScheme({ tipo: 'passos', titulo: 'Fases', colunas: ['x'], linhas: [], itens: ['a', ' ', 'b', 'c'] })).toEqual({ tipo: 'passos', titulo: 'Fases', colunas: [], linhas: [], itens: ['a', 'b', 'c'] });
  });
  it('tira mnemônico ou esquema que cite artigo fora das fontes', () => {
    const [c] = cleanConcepts([{ ...concepts[0]!, mnemonico: 'Lembre do art. 5º da CF', esquema: { ...cmp, titulo: 'CF, art. 99' } }], { provided, subject: 'Direito Constitucional' });
    expect(c!.mnemonico).toBe('');
    expect(c!.esquema).toBeNull();
    const [ok] = cleanConcepts([{ ...concepts[0]!, mnemonico: ' LIMPE ', esquema: cmp }], { provided, subject: 'Direito Constitucional' });
    expect(ok!.mnemonico).toBe('LIMPE');
    expect(ok!.esquema?.tipo).toBe('comparacao');
  });
});

describe('roteiro em duas partes', () => {
  const sk = { titulo: 'Atos', conceitos: [{ id: 'c1', nome: 'Competência', essencial: 'Quem pode praticar o ato.', base: '' }, { id: 'c2', nome: 'Forma', essencial: 'Como o ato se exterioriza.', base: '' }] };
  const esquema = { tipo: 'passos' as const, titulo: 'Etapas', colunas: [], linhas: [], itens: ['a', 'b', 'c'] };

  it('junta o material ao esqueleto pelo id; conceito sem material ensina pela ideia central', async () => {
    const { mergeDetails } = await import('./tutor.ts');
    const out = mergeDetails(sk, { conceitos: [{ id: 'c2', explicacao: ' Forma é o modo. ', outro_jeito: 'Ex.', mnemonico: '', esquema }] })!;
    expect(out.conceitos.map((c) => c.explicacao)).toEqual(['Quem pode praticar o ato.', 'Forma é o modo.']);
    expect(out.conceitos[1]!.esquema).toEqual(esquema);
    expect(out.conceitos[0]!.esquema.tipo).toBe('nenhum');
  });

  it('sem material nenhum, a aula não começa', async () => {
    const { mergeDetails } = await import('./tutor.ts');
    expect(mergeDetails(sk, null)).toBeNull();
    expect(mergeDetails(sk, { conceitos: [{ id: 'x9', explicacao: 'outro', outro_jeito: '', mnemonico: '', esquema }] })).toBeNull();
  });

  it('reforço é pedido à parte, com as regras da construção, e o início não pede reforço', async () => {
    const { tutorQuestionsPrompt: prompt } = await import('./tutor.ts');
    const input = { banca: 'VUNESP', cargo: '', subject: 'Direito Administrativo', title: 'Atos', topics: [], law: [], format: '' };
    expect(prompt(input, sk, 'construcao')).not.toMatch(/ids r1/);
    expect(prompt(input, sk, 'reforco')).toMatch(/SÓ as de reforço \(ids r1…\)/);
  });
});

describe('listsOptions', () => {
  const curta = (enunciado: string, extra: Partial<TutorQuestion> = {}) => q('v1', { formato: 'curta', enunciado, alternativas: [], gabarito: 'adversidade', aceitas: ['adversativa'], erros: [], distratores: ['concessão', 'explicação', 'conclusão'], ...extra });

  it('pega o enunciado que oferece a resposta e um distrator', () => {
    expect(listsOptions(curta("No período 'O prazo transcorreu, contudo a intimação valeu', a conjunção estabelece relação de adversidade ou de concessão?"))).toBe(true);
  });
  it('pega dois distratores no enunciado, sem acento e em maiúsculas', () => {
    expect(listsOptions(curta('A relação é de CONCESSAO ou de Conclusao?'))).toBe(true);
  });
  it('deixa passar a pergunta que não lista opções ou cita só uma', () => {
    expect(listsOptions(curta("Que relação a conjunção 'contudo' estabelece?"))).toBe(false);
    expect(listsOptions(curta('Diferente da concessão, que relação o "contudo" marca?'))).toBe(false);
  });
  it('ignora palavra que só contém a opção e formatos fechados', () => {
    expect(listsOptions(curta('As concessões e as conclusões do texto: que relação há?'))).toBe(false);
    expect(listsOptions(curta('É adversidade ou concessão?', { formato: 'certo_errado' }))).toBe(false);
  });
  it('cleanQuestions descarta a lacuna que lista as opções', () => {
    const lac = q('f1', { formato: 'lacuna', enunciado: 'Entre legalidade e moralidade, o princípio da ___ obriga o agente a agir conforme a lei.', alternativas: [], gabarito: 'legalidade', aceitas: [], erros: [], distratores: ['moralidade', 'publicidade', 'eficiência'] });
    const { kept, dropped } = cleanQuestions([lac], { concepts, provided, subject: 'Direito Administrativo' });
    expect(kept).toHaveLength(0);
    expect(dropped[0]?.motivo).toBe('enunciado lista as opções');
  });
});
