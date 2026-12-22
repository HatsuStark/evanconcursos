import { describe, expect, it } from 'vitest';
import { alignRefsToSubject, words } from './plan-align.ts';
import type { LawArticle } from './plan-coverage.ts';

const T = 'PARTE GERAL › LIVRO III – DOS FATOS JURÍDICOS › TÍTULO I – DO NEGÓCIO JURÍDICO';
const DEF = `${T} › CAPÍTULO IV – DOS DEFEITOS DO NEGÓCIO JURÍDICO`;
const span = (from: number, to: number, heading: string): LawArticle[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ num: from + i, suffix: '', revoked: false, heading }));
// Trecho do Código Civil como está em legal_articles.
const CC: LawArticle[] = [
  ...span(104, 114, `${T} › CAPÍTULO I – DISPOSIÇÕES GERAIS`),
  ...span(115, 120, `${T} › CAPÍTULO II – DA REPRESENTAÇÃO`),
  ...span(121, 137, `${T} › CAPÍTULO III – DA CONDIÇÃO, DO TERMO E DO ENCARGO`),
  ...span(138, 144, `${DEF} › Seção I – Do Erro ou Ignorância`),
  ...span(145, 150, `${DEF} › Seção II – Do Dolo`),
  ...span(151, 155, `${DEF} › Seção III – Da Coação`),
  ...span(156, 156, `${DEF} › Seção IV – Do Estado de Perigo`),
  ...span(157, 157, `${DEF} › Seção V – Da Lesão`),
  ...span(158, 165, `${DEF} › Seção VI – Da Fraude Contra Credores`),
  ...span(166, 184, `${T} › CAPÍTULO V – DA INVALIDADE DO NEGÓCIO JURÍDICO`),
];
const run = (list: { title: string; keyword?: string; refs: { law: string; ranges: { from: number; to: number }[] }[] }[], skip?: Set<string>) =>
  alignRefsToSubject(list, (k) => (k === 'CC' ? CC : null), (k) => k, skip);

describe('alignRefsToSubject', () => {
  it('troca a faixa que fala de outro assunto pelo capítulo do assunto da sessão', () => {
    const r = run([{ title: 'Negócio jurídico: condição, termo e encargo (CC, arts. 115 a 120)', keyword: 'condição termo encargo', refs: [{ law: 'CC', ranges: [{ from: 115, to: 120 }] }] }]);
    expect(r.sessions[0]!.refs![0]!.ranges).toEqual([{ from: 121, to: 137 }]);
    expect(r.sessions[0]!.title).toBe('Negócio jurídico: condição, termo e encargo (CC, arts. 121 a 137)');
    expect(r.fixes).toHaveLength(1);
  });

  it('com duas faixas, só a errada muda', () => {
    const r = run([{ title: 'Condição, termo, encargo e defeitos do negócio jurídico: erro, dolo, coação, fraude e lesão, Código Civil, arts. 115 a 120 e 138 a 159', keyword: 'defeitos do negócio jurídico', refs: [{ law: 'CC', ranges: [{ from: 115, to: 120 }, { from: 138, to: 159 }] }] }]);
    expect(r.sessions[0]!.refs![0]!.ranges).toEqual([{ from: 121, to: 137 }, { from: 138, to: 159 }]);
    expect(r.sessions[0]!.title).toContain('arts. 121 a 137 e 138 a 159');
  });

  it('não mexe em faixa certa', () => {
    const list = [
      { title: 'Representação: CC, arts. 115 a 120', keyword: 'representação', refs: [{ law: 'CC', ranges: [{ from: 115, to: 120 }] }] },
      { title: 'Defeitos do negócio jurídico: CC, arts. 138 a 165', keyword: 'defeitos do negócio jurídico', refs: [{ law: 'CC', ranges: [{ from: 138, to: 165 }] }] },
      { title: 'Erro e dolo: CC, arts. 138 a 150', keyword: 'erro dolo', refs: [{ law: 'CC', ranges: [{ from: 138, to: 150 }] }] },
      { title: 'Negócio jurídico: disposições gerais, CC, arts. 104 a 114', keyword: 'negócio jurídico', refs: [{ law: 'CC', ranges: [{ from: 104, to: 114 }] }] },
    ];
    expect(run(list).fixes).toEqual([]);
  });

  it('não leva a faixa para artigos que outra sessão já estuda', () => {
    const r = run([
      { title: 'Condição, termo e encargo: CC, arts. 115 a 120', refs: [{ law: 'CC', ranges: [{ from: 115, to: 120 }] }] },
      { title: 'Elementos acidentais: CC, arts. 121 a 137', refs: [{ law: 'CC', ranges: [{ from: 121, to: 137 }] }] },
    ]);
    expect(r.fixes).toEqual([]);
  });

  it('assunto vago ou lei sem cabeçalho: fica como veio', () => {
    expect(run([{ title: 'Negócio jurídico: CC, arts. 115 a 120', refs: [{ law: 'CC', ranges: [{ from: 115, to: 120 }] }] }]).fixes).toEqual([]);
    const other = alignRefsToSubject([{ title: 'Condição, termo e encargo: X, arts. 1 a 5', refs: [{ law: 'X', ranges: [{ from: 1, to: 5 }] }] }],
      () => span(1, 9, ''), (k) => k);
    expect(other.fixes).toEqual([]);
  });

  it('lei que o edital enumera: os artigos ficam e a sessão ganha o nome oficial deles', () => {
    const r = run([{ title: 'Negócio jurídico: condição, termo e encargo (CC, arts. 115 a 120)', keyword: 'condição termo encargo', refs: [{ law: 'CC', ranges: [{ from: 115, to: 120 }] }] }], new Set(['CC']));
    expect(r.sessions[0]!.refs![0]!.ranges).toEqual([{ from: 115, to: 120 }]);
    expect(r.sessions[0]!.title).toBe('Representação: CC, arts. 115 a 120');
    expect(r.sessions[0]!.keyword).toBe('representação');
    expect(r.fixes).toMatchObject([{ kind: 'rename', keyword: 'representação' }]);
  });

  it('lei que o edital enumera, com duas faixas: renomeia só se a faixa errada for a maior parte', () => {
    const title = 'Condição, termo, encargo e defeitos do negócio jurídico: erro, dolo, coação, fraude e lesão, Código Civil, arts. 115 a 120 e 138 a 159';
    // 115 a 120 (6 artigos) não bate, 138 a 159 (22) bate: o título é quase todo certo e fica.
    expect(run([{ title, keyword: 'defeitos do negócio jurídico', refs: [{ law: 'CC', ranges: [{ from: 115, to: 120 }, { from: 138, to: 159 }] }] }], new Set(['CC'])).fixes).toEqual([]);
    // 115 a 120 e 138 a 140: a errada é a maior parte; nome das duas, palavra-chave fica (fala de uma delas).
    const r = run([{ title: 'Condição, termo, encargo e erro: CC, arts. 115 a 120 e 138 a 140', keyword: 'erro', refs: [{ law: 'CC', ranges: [{ from: 115, to: 120 }, { from: 138, to: 140 }] }] }], new Set(['CC']));
    expect(r.sessions[0]!.title).toBe('Representação e erro ou ignorância: CC, arts. 115 a 120, 138 a 140');
    expect(r.sessions[0]!.keyword).toBe('erro');
  });

  it('lei que o edital enumera, nome certo: nada muda', () => {
    expect(run([{ title: 'Representação: CC, arts. 115 a 120', keyword: 'representação', refs: [{ law: 'CC', ranges: [{ from: 115, to: 120 }] }] }], new Set(['CC'])).fixes).toEqual([]);
  });

  it('words tira acento, plural e palavras de estrutura', () => {
    expect(words('CAPÍTULO III – DAS CONDIÇÕES, dos Termos e do Encargo')).toEqual(['condicao', 'termo', 'encargo']);
  });
});
