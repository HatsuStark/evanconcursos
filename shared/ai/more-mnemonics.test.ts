import { describe, expect, it } from 'vitest';
import { cleanMnemonics, moreMnemonicsPrompt, MNEMO_MORE_MAX } from './more-mnemonics.ts';

const m = (alvo: string, mnemonico: string, explicacao = 'x') => ({ alvo, mnemonico, explicacao });

describe('cleanMnemonics', () => {
  it('tira vazios e os que repetem a revisão ou entre si (sem acento nem caixa)', () => {
    const existing = [m('Princípios do art. 37', 'LIMPE')];
    const out = cleanMnemonics([m('Princípios do art. 37', 'outro'), m('Requisitos', 'limpe'), m('', 'ABC'), m('Prazos', 'PRAZO'), m('Prazós', 'XYZ')], existing);
    expect(out).toEqual([m('Prazos', 'PRAZO')]);
  });
  it('limita a quantidade e corta textos longos', () => {
    const many = Array.from({ length: 6 }, (_, i) => m(`Alvo ${i}`, `M${i}`, 'e'.repeat(600)));
    const out = cleanMnemonics(many);
    expect(out).toHaveLength(MNEMO_MORE_MAX);
    expect(out[0]!.explicacao.length).toBeLessThanOrEqual(420);
  });
});

describe('moreMnemonicsPrompt', () => {
  it('leva os fatos e os mnemônicos que o aluno já tem', () => {
    const p = moreMnemonicsPrompt({ subject: 'Direito Administrativo', title: 'Princípios', banca: 'FGV' }, { memorizar: ['Legalidade, impessoalidade…'], mnemonicos: [m('Princípios', 'LIMPE')] });
    expect(p).toContain('Legalidade, impessoalidade');
    expect(p).toContain('LIMPE (Princípios)');
    expect(p).toContain('banca FGV');
  });
});
