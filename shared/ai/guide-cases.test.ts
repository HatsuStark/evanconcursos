import { describe, expect, it } from 'vitest';
import { caseText, casesText, cleanCases, contradictsAnswer, numbersIn } from './guide-cases.ts';
import { guidePrompt, verifyGuide, type Guide } from './guide.ts';

const ok = { apos: 2, tipo: 'na_pratica', enunciado: 'Ana foi demitida sem processo. Vale?', opcoes: ['Vale', 'Não vale'], correta: 1, explicacao: 'Sem processo, a demissão é nula.' };

describe('casos da apostila', () => {
  it('ficam só os completos, presos aos parágrafos da seção e na ordem do texto', () => {
    const out = cleanCases([
      { ...ok, apos: 3 },
      { ...ok, apos: 9, enunciado: 'Fora da faixa vai para o fim.' },
      { ...ok, correta: 2 },                        // resposta fora das opções
      { ...ok, opcoes: ['Vale'] },                  // uma opção só
      { ...ok, opcoes: ['Vale', 'vale'] },          // opções repetidas
      { ...ok, explicacao: '' },
      { ...ok, apos: 1, tipo: 'qualquer' },         // tipo desconhecido vira "na prática"
    ], 3);
    expect(out.map((c) => [c.apos, c.tipo])).toEqual([[1, 'na_pratica'], [3, 'na_pratica'], [3, 'na_pratica']]);
    expect(out[2]!.enunciado).toBe('Fora da faixa vai para o fim.');
  });
  it('sem lista ou com destaque sem marcação, nada', () => {
    expect(cleanCases(undefined, 2)).toEqual([]);
    expect(cleanCases([{ ...ok, enunciado: 'O termo destacado está errado?' }], 2, (t) => /destacad/.test(t))).toEqual([]);
  });
  it('tira o colchete das citações e o ponto final das opções', () => {
    const [c] = cleanCases([{ ...ok, opcoes: ['Vale.', 'Não vale..'], explicacao: 'Nula, conforme o [CF, art. 41], § 1º.' }], 2);
    expect(c!.opcoes).toEqual(['Vale', 'Não vale']);
    expect(c!.explicacao).toBe('Nula, conforme o CF, art. 41, § 1º.');
  });
  it('em texto corrido leva a resposta', () => {
    expect(caseText(ok as never)).toBe('Resolva o caso: Ana foi demitida sem processo. Vale? Resposta: Não vale. Sem processo, a demissão é nula.');
  });
  it('a conferência limpa os casos e lê as citações deles', () => {
    const g = { titulo: 'T', introducao: '', objetivos: [], esquema: [], quadros: [], legislacao: [], memorizar: [], mnemonicos: [], gatilhos: [], pontos_banca: [], pegadinhas: [], resumo: [], questoes: [], perguntas: [], depende_legislacao: false,
      secoes: [{ titulo: 'S', prioridade: 'alta', texto: 'p1\n\np2', exemplos: [], como_banca_cobra: '', casos: [{ ...ok, explicacao: 'Nula pelo art. 999 do CP.' }, { ...ok, correta: 5 }] }] } as unknown as Guide;
    const v = verifyGuide(g, [], 'Direito Penal');
    expect(v.guide.secoes[0]!.casos).toHaveLength(1);
    expect(v.unverified).toContain('CP, art. 999');
  });
  it('o texto pede casos no formato da banca; a revisão curta não', () => {
    const base = { banca: 'Cebraspe', cargo: 'Analista', subject: 'Direito', title: 'Tema', topics: [], law: [] };
    const texto = guidePrompt({ ...base, depth: 'completa', part: 'texto', format: 'certo e errado' });
    expect(texto).toContain('parece_mas_nao');
    expect(texto).toContain('certo ou errado (opções ["Certo", "Errado"])');
    expect(guidePrompt({ ...base, depth: 'completa', part: 'pratica' })).not.toContain('parece_mas_nao');
    expect(guidePrompt({ ...base, depth: 'revisao' })).not.toContain('parece_mas_nao');
  });
  it('lê números em algarismos e por extenso', () => {
    expect([...numbersIn('O art. 1.997, § 2º, dá trinta dias; cento e vinte e cinco; quarenta e cinco; um prazo')].sort((a, b) => a - b)).toEqual([2, 30, 45, 125, 1997]);
  });
  it('caso com explicação que dá o número de outra opção sai (resposta trocada)', () => {
    const prazo = { ...ok, enunciado: 'Qual o prazo do credor?', opcoes: ['30 dias', '60 dias', '90 dias', 'Não há prazo'], correta: 1,
      explicacao: 'O art. 1.997, § 2º, dá ao credor o prazo de trinta dias para iniciar a ação de cobrança.' };
    expect(contradictsAnswer(prazo)).toBe(true);
    expect(contradictsAnswer({ ...prazo, correta: 0 })).toBe(false);
    expect(contradictsAnswer(ok)).toBe(false);
    expect(cleanCases([prazo], 2)).toEqual([]);
    expect(casesText([prazo as never])).toEqual([]);
  });
  it('a resposta por extenso decide a posição; resposta fora das opções derruba o caso', () => {
    expect(cleanCases([{ ...ok, correta: 0, resposta: 'Não vale.' }], 2)[0]!.correta).toBe(1);
    expect(cleanCases([{ ...ok, resposta: 'Talvez' }], 2)).toEqual([]);
  });
  it('o prompt pede todos os fatos da condição e a explicação antes da resposta', () => {
    const texto = guidePrompt({ banca: 'FGV', cargo: 'Analista', subject: 'Direito', title: 'Tema', topics: [], law: [], depth: 'completa', part: 'texto' });
    expect(texto).toContain('nunca deixe a resposta depender de um fato');
    expect(texto).toContain('Escreva a explicação primeiro');
  });
});
