import { describe, expect, it } from 'vitest';
import { bancaStyle, combineTarget, styleBlock } from './banca-style.ts';
import { fixListPunctuation, generatedPrompt, generatedTheme } from './generated.ts';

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
