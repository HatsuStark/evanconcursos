import { describe, expect, it } from 'vitest';
import { applyCheck, checkItems, checkPrompt } from './guide-check.ts';
import type { Guide } from './guide.ts';

const caso = (enunciado: string) => ({ apos: 1, tipo: 'na_pratica' as const, enunciado, opcoes: ['Sim', 'Não'], correta: 0, explicacao: 'Porque sim.' });
const guide = (): Guide => ({
  titulo: 'T', introducao: 'Intro.', objetivos: ['Saber prazos'], esquema: [],
  secoes: [{ titulo: 'Decadência', prioridade: 'alta', texto: 'A regra é de seis meses.\n\nNa violência doméstica, o prazo é de 24 meses.', exemplos: ['Ex 1'], como_banca_cobra: '',
    casos: [caso('Ana pode?'), caso('Bia pode?')] }],
  quadros: [{ titulo: 'Prazos', colunas: ['Caso', 'Prazo'], linhas: [['Regra', '6 meses'], ['Doméstica', '24 meses']] }],
  legislacao: [], memorizar: ['Decadência: 6 meses', 'Doméstica: 24 meses'], mnemonicos: [],
  gatilhos: [{ pista: 'Qual o prazo na violência doméstica?', resposta: '24 meses (CPP, art. 38, § 2º).' }],
  pontos_banca: [], pegadinhas: [], resumo: [], perguntas: [],
  questoes: [{ enunciado: 'Prazo?', alternativas: ['6', '12'], gabarito: 'A', comentario: 'x' }], depende_legislacao: true,
} as unknown as Guide);
const p = (id: string, trecho = '', correcao = '') => ({ id, analise: '', motivo: 'erro', trecho, correcao });

describe('conferência da apostila', () => {
  it('numera parágrafos, casos, quadros e listas, e manda a lei junto', () => {
    const ids = checkItems(guide()).map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(['intro', 'obj1', 's1.p1', 's1.p2', 's1.c1', 's1.c2', 's1.e1', 'quadro1.l2', 'mem2', 'gat1', 'q1']));
    expect(checkItems(guide()).find((i) => i.id === 's1.c1')!.text).toContain('Marcada como correta: Sim');
    const prompt = checkPrompt({ subject: 'Processo Penal', title: 'Ação penal', law: [{ ref: 'CPP, art. 38', text: '§ 2º ... 12 (doze) meses' }] }, checkItems(guide()));
    expect(prompt).toContain('[CPP, art. 38] § 2º ... 12 (doze) meses');
    expect(prompt).toContain('[s1.p2] Na violência doméstica');
  });
  it('troca o trecho errado sem mexer nos parágrafos; tira caso e questão; item sem correção sai', () => {
    const r = applyCheck(guide(), [
      p('s1.p2', 'de 24 meses', 'de 12 meses'), p('quadro1.l2', '24 meses', '12 meses'), p('gat1', '24 meses', '12 meses'), p('mem2', 'não está aqui', 'x'),
      p('s1.c1'), p('s1.c1'), p('q1'), p('s9.p1', 'a', 'b'),
    ]);
    const s = r.guide.secoes[0]!;
    expect(s.texto).toBe('A regra é de seis meses.\n\nNa violência doméstica, o prazo é de 12 meses.');
    expect(s.casos.map((c) => c.enunciado)).toEqual(['Bia pode?']);
    expect(r.guide.quadros[0]!.linhas[1]).toEqual(['Doméstica', '12 meses']);
    expect(r.guide.gatilhos[0]!.resposta).toBe('12 meses (CPP, art. 38, § 2º).');
    expect(r.guide.memorizar).toEqual(['Decadência: 6 meses']);
    expect(r.guide.questoes).toEqual([]);
    expect([r.fixed, r.removed]).toEqual([3, 3]);
  });
  it('parágrafo sem trecho exato fica e é registrado; a apostila original não muda', () => {
    const g = guide();
    const r = applyCheck(g, [p('s1.p1', 'texto que não existe', 'y')]);
    expect(r.guide.secoes[0]!.texto).toBe(g.secoes[0]!.texto);
    expect(r.kept).toEqual(['s1.p1: erro']);
    applyCheck(g, [p('s1.c1')]);
    expect(g.secoes[0]!.casos).toHaveLength(2);
  });
  it('ficha da revisão: numera cada pedaço, corrige no lugar, tira item de bloco sem correção e refaz o esquema', () => {
    const ficha = {
      subtitulo: 's', conceito_chave: 'Prazo de seis meses.', icone: 'prazo' as const,
      blocos: [{ titulo: 'Regra', icone: 'lei' as const, itens: ['Prazo de **seis meses**', 'Conta do conhecimento'] }],
      sintese: 'A → B', como_cai: { afirmacao: 'Prazo é de um ano.', explicacao: 'São seis meses.', gabarito: 'Errado' as const },
      distincao: { termos: 'A × B', explicacao: 'd' }, exemplo: { situacao: 's', solucao: 'r' }, pegadinha: { frase: '"p"', explicacao: 'Errado porque doze meses.' },
      passo_mental: ['Ache'], para_fixar: ['Q?'],
    };
    const g = { ...guide(), ficha };
    const ids = checkItems(g).map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(['fc.conceito', 'fc.b1.i1', 'fc.b1.i2', 'fc.sintese', 'fc.como', 'fc.peg', 'fc.passo1', 'fc.fix1']));
    const r = applyCheck(g, [p('fc.conceito', 'seis meses', 'oito meses'), p('fc.b1.i2', 'inexistente', 'x'), p('fc.peg', 'nada', 'x'), p('fc.como')]);
    expect(r.guide.ficha.conceito_chave).toBe('Prazo de oito meses.');
    expect(r.guide.ficha.blocos[0]!.itens).toEqual(['Prazo de **seis meses**']);
    expect(r.guide.esquema).toEqual([{ topico: 'Regra', itens: ['Prazo de seis meses'] }]);
    expect(r.guide.ficha.pegadinha.explicacao).toBe('');
    expect(r.guide.ficha.como_cai.afirmacao).toBe('');
    expect(g.ficha.conceito_chave).toBe('Prazo de seis meses.');
  });
});
