import { describe, expect, it } from 'vitest';
import { bancaStyle, combineTarget, needsTrecho, quotesInText, styleBlock, styleKind } from './banca-style.ts';
import { aiHtml, arrangeBatch, fixListPunctuation, generatedPrompt, generatedTheme, numValue, sameAnswer, themeFamily, toPublic } from './generated.ts';

describe('molde da banca nas questões da IA', () => {
  it('reconhece as quatro bancas pelo nome do edital', () => {
    expect(bancaStyle('FGV')).toBe('fgv');
    expect(bancaStyle('Fundação Getúlio Vargas')).toBe('fgv');
    expect(bancaStyle('VUNESP')).toBe('vunesp');
    expect(bancaStyle('Fundação Carlos Chagas (FCC)')).toBe('fcc');
    expect(bancaStyle('CESPE / CEBRASPE')).toBe('cebraspe');
    expect(bancaStyle('IBFC')).toBe('geral');
    expect(bancaStyle('')).toBe('geral');
  });

  it('combinação: duas em lote de 4+, uma em lote menor, nenhuma sem dois trechos ou fora de lei', () => {
    expect(combineTarget(5, 4, true)).toBe(2);
    expect(combineTarget(3, 4, true)).toBe(1);
    expect(combineTarget(5, 1, true)).toBe(0);
    expect(combineTarget(5, 4, false)).toBe(0);
  });

  it('certo ou errado no CEBRASPE usa o molde de item; múltipla, o de alternativas', () => {
    expect(styleBlock('cebraspe', true, 2)).toMatch(/julgue o item/i);
    expect(styleBlock('cebraspe', false, 0)).not.toMatch(/julgue o item/i);
    expect(styleBlock('geral', false, 0)).toBe('');
    expect(styleBlock('geral', false, 2)).toMatch(/pelo menos 2 questões/);
  });

  it('o prompt traz o molde da banca e a exigência de combinar quando há dois trechos de lei', () => {
    const base = { cargo: 'Escrevente', subject: 'Direito Processual Civil', title: 'Citação', keyword: '', format: 'multipla escolha', n: 5, avoid: [] };
    const law = [{ ref: 'CPC, art. 238', text: 'Citação é o ato…' }, { ref: 'CPC, art. 239', text: 'Para a validade do processo…' }];
    const fgv = generatedPrompt({ ...base, banca: 'FGV', law });
    expect(fgv).toMatch(/Município Alfa/);
    expect(fgv).toMatch(/pelo menos 2 questões do lote exigem juntar dois dispositivos/);
    expect(generatedPrompt({ ...base, banca: 'FCC', law })).toMatch(/APENAS em/);
    expect(generatedPrompt({ ...base, banca: 'FGV', law: law.slice(0, 1) })).not.toMatch(/juntar dois dispositivos/);
  });

  it('o estilo entra na chave do tema; sem banca conhecida, a chave fica como era', () => {
    expect(generatedTheme('Direito Civil', 'Contratos', '', 'fgv')).not.toBe(generatedTheme('Direito Civil', 'Contratos', '', 'cebraspe'));
    expect(generatedTheme('Direito Civil', 'Contratos', '', 'geral')).toBe(generatedTheme('Direito Civil', 'Contratos'));
  });

  it('ponto e vírgula do molde da FGV: depois de embaralhar, só a última fecha com ponto', () => {
    expect(fixListPunctuation(['é válido;', 'é nulo.', 'é anulável;', 'é ineficaz;', 'é inexistente;'])).toEqual(['é válido;', 'é nulo;', 'é anulável;', 'é ineficaz;', 'é inexistente.']);
    expect(fixListPunctuation(['Frase um.', 'Frase dois.', 'Frase três.'])).toEqual(['Frase um.', 'Frase dois.', 'Frase três.']);
  });
});

describe('molde da banca fora de lei', () => {
  it('tema de língua não recebe o molde de lei', () => {
    const p = generatedPrompt({ banca: 'FGV', cargo: '', subject: 'Língua Portuguesa', title: 'Crase', keyword: '', law: [], format: 'multipla escolha', n: 5, avoid: [] });
    expect(p).not.toMatch(/Município Alfa/);
  });
});

describe('molde da banca em Português, Matemática e Informática', () => {
  const base = { cargo: '', keyword: '', law: [], format: 'multipla escolha', n: 5, avoid: [] };
  it('Português da VUNESP, FCC e CEBRASPE traz trecho em cada questão; o da FGV, frases soltas', () => {
    expect(needsTrecho('vunesp', 'lingua')).toBe(true);
    expect(needsTrecho('cebraspe', 'lingua')).toBe(true);
    expect(needsTrecho('fgv', 'lingua')).toBe(false);
    expect(needsTrecho('geral', 'lingua')).toBe(false);
    expect(generatedPrompt({ ...base, banca: 'VUNESP', subject: 'Língua Portuguesa', title: 'Pontuação' })).toMatch(/Trecho: cada questão abre com um trecho original/);
    expect(generatedPrompt({ ...base, banca: 'FGV', subject: 'Língua Portuguesa', title: 'Pontuação' })).toMatch(/Assinale a frase em que/);
    expect(generatedPrompt({ ...base, banca: 'FGV', subject: 'Língua Portuguesa', title: 'Pontuação' })).not.toMatch(/Trecho: cada questão abre/);
  });
  it('Informática tem molde próprio; limpeza e primeiros socorros ficam sem molde', () => {
    expect(styleKind('pratica', 'Noções de Informática', 'Excel')).toBe('info');
    expect(styleKind('pratica', 'Conhecimentos Específicos', 'Higienização e limpeza')).toBe('pratica');
    expect(generatedPrompt({ ...base, banca: 'VUNESP', subject: 'Noções de Informática', title: 'Planilhas no Excel' })).toMatch(/configuração padrão/);
    expect(styleBlock('vunesp', false, 0, 'pratica')).toBe('');
  });
  it('Matemática da FGV: resultado curto com ponto e vírgula', () => {
    expect(generatedPrompt({ ...base, banca: 'FGV', subject: 'Matemática', title: 'Análise combinatória' })).toMatch(/MACAPA/);
  });
  it('questão que cita trecho fora do texto sai; com reticências, vale cada palavra', () => {
    const texto = 'Estamos habituados a considerar a coragem a ausência de medo. Bem, uma pessoa assim pode ser admirável, mas não penso que a palavra seja a mais adequada.';
    expect(quotesInText({ enunciado: 'Em “uma pessoa assim pode ser admirável” (1º parágrafo), a vírgula…', alternativas: [] }, texto)).toBe(true);
    expect(quotesInText({ enunciado: 'Em “… pode ser admirável, mas não penso …” (1º parágrafo)…', alternativas: [] }, texto)).toBe(true);
    expect(quotesInText({ enunciado: 'Em “a bravura dos navegantes portugueses” (2º parágrafo)…', alternativas: [] }, texto)).toBe(false);
  });
  it('aspas curtas no meio não desalinham a conferência (caso real do teste)', () => {
    const texto = 'Enganava-se, contudo, pois a máquina apenas multiplicou o volume de incidentes que exigem discernimento humano.';
    expect(quotesInText({ enunciado: 'Considere o trecho: "Enganava-se, contudo, pois a máquina apenas multiplicou o volume de incidentes..." (2º parágrafo).',
      alternativas: ['a conjunção "contudo" está intercalada, o que torna obrigatório o isolamento.', 'a troca de "contudo" por "portanto" manteria o sentido.'] }, texto)).toBe(true);
  });
  it('alternativas numéricas em ordem crescente, com a letra certa acompanhando', () => {
    for (let i = 0; i < 5; i++) {
      const [q] = arrangeBatch([{ enunciado: 'A probabilidade é:', alternativas: ['4/9;', '1/2;', '23/45;', '3/5;', '2/3.'], gabarito: 'A', fundamento: '', dispositivos: [] }]);
      expect(q!.alternativas).toEqual(['4/9;', '1/2;', '23/45;', '3/5;', '2/3.']);
      expect(q!.gabarito).toBe('A');
    }
    expect(numValue('R$ 1.020,00.')).toBe(1020);
    expect(numValue('8 horas.')).toBe(8);
    expect(numValue('Pedro escolheu Menta.')).toBeNaN();
  });
  it('enunciado da IA: parágrafos, quebras e tabela em texto viram HTML', () => {
    expect(aiHtml('Planilha:\n\n| | A | B |\n|---|---|---|\n| 1 | 10 | Cível |\n\nNa célula C1:\n=PROCV(25; A2:B5; 2)'))
      .toBe('<p>Planilha:</p><table><tr><td></td><td>A</td><td>B</td></tr><tr><td>1</td><td>10</td><td>Cível</td></tr></table><p>Na célula C1:<br>=PROCV(25; A2:B5; 2)</p>');
  });
  it('trecho fica no enunciado (sem texto associado), e alternativa que cita passagem fora dele é pega', () => {
    const enunciado = 'Bem, uma pessoa assim pode ser admirável, mas não penso que a palavra seja a mais adequada.\n\nNo trecho, a vírgula depois de “admirável” é empregada para';
    const r = toPublic({ enunciado, alternativas: ['um', 'dois', 'três', 'quatro', 'cinco'], gabarito: 'A', fundamento: '' }, { qid: 'ia-1', format: 'multipla escolha', materia: 'Língua Portuguesa', assunto: 'Pontuação', theme: 't', year: 2026 })!;
    expect(r.payload.textos).toEqual([]);
    expect(r.payload.enunciado.startsWith('<p>Bem, uma pessoa')).toBe(true);
    expect(quotesInText({ enunciado: '', alternativas: ['separar “mas não penso que a palavra” por ser adversativa.'] }, enunciado)).toBe(true);
    expect(quotesInText({ enunciado: '', alternativas: ['isolar “os navegantes portugueses de outrora” como aposto.'] }, enunciado)).toBe(false);
  });
});

describe('família do tema', () => {
  it('a chave de cada banca e a geral entram juntas, a partir de qualquer uma delas', () => {
    const geral = generatedTheme('Direito Processual Penal', 'Incidentes', 'Oficial'), vunesp = generatedTheme('Direito Processual Penal', 'Incidentes', 'Oficial', 'vunesp');
    expect(themeFamily(vunesp)).toContain(geral);
    expect(themeFamily(geral)).toContain(vunesp);
    expect(themeFamily(vunesp)).toHaveLength(5);
  });
  it('as respostas da questão real repetida (v5 e v7) contam como repetição', () => {
    expect(sameAnswer('não poderá ser pronunciada decisão nesses embargos antes de passar em julgado a sentença condenatória.',
      'a decisão sobre ambos os embargos não poderá ser pronunciada antes de passar em julgado a sentença condenatória.')).toBe(true);
  });
});
