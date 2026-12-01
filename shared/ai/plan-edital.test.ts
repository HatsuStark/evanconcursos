import { describe, expect, it } from 'vitest';
import { editalArticleGuide, fillArticleGaps, requiredLaws, strictLaws, trimToEdital, type LawArticle } from './plan-coverage.ts';
import type { LawEntry } from '../legal/registry.ts';

// Estatuto paulista como achado no edital (entrada fora do registro), e o item real do edital do TJSP.
const SP: LawEntry = { key: 'sp-lei-10261-1968', short: 'Lei SP 10.261/1968', name: 'Lei SP 10.261/1968', urn: 'ctresb:sp:lei:10261:1968', match: /(?:\bLei\b)[^\d\n]{0,40}?10\.?261\b/i };
const TOPIC = '5. DIREITO ADMINISTRATIVO: Estatuto dos Funcionários Públicos Civis do Estado de São Paulo (Lei n.º 10.261/68) – artigos 1º; 3º; 4º; 11; 13; 14; 46; 47; 57; 78; 110; 120; 127; 176;';
const H = {
  pre: 'TÍTULO I — Disposições Preliminares',
  prov: 'TÍTULO II — DO PROVIMENTO › CAPÍTULO I — Do Provimento',
  nom: 'TÍTULO II — DO PROVIMENTO › CAPÍTULO II — Das Nomeações › SEÇÃO I — Das Formas de Nomeação',
  posse: 'TÍTULO II — DO PROVIMENTO › CAPÍTULO XII — Da Posse',
};
const a = (num: number, heading: string): LawArticle => ({ num, suffix: '', revoked: false, heading });
const required = () => requiredLaws([TOPIC], 'Direito Administrativo', [SP]).map((r) => ({
  ...r, articles: [a(1, H.pre), a(3, H.pre), a(4, H.pre), a(11, H.prov), a(13, H.nom), a(46, H.posse), a(47, H.posse)],
}));
const cite = () => 'Lei SP 10.261/1968';

describe('artigos do edital no cronograma', () => {
  it('leva ao prompt o assunto oficial de cada artigo pedido', () => {
    expect(editalArticleGuide(required(), cite)).toEqual([
      'Lei SP 10.261/1968, arts. 1, 3 a 4: TÍTULO I — Disposições Preliminares',
      'Lei SP 10.261/1968, art. 11: TÍTULO II — DO PROVIMENTO › CAPÍTULO I — Do Provimento',
      'Lei SP 10.261/1968, art. 13: CAPÍTULO II — Das Nomeações › SEÇÃO I — Das Formas de Nomeação',
      'Lei SP 10.261/1968, arts. 46 a 47: TÍTULO II — DO PROVIMENTO › CAPÍTULO XII — Da Posse',
    ]);
  });

  it('lei citada só por artigos é estrita; com assunto sem artigo, não', () => {
    expect(strictLaws([TOPIC], 'Direito Administrativo', [SP]).has(SP.key)).toBe(true);
    expect(strictLaws([TOPIC, 'Lei 10.261/68: regime disciplinar'], 'Direito Administrativo', [SP]).has(SP.key)).toBe(false);
  });

  it('tira artigos fora do edital e a sessão que só tinha eles', () => {
    const r = trimToEdital([
      { title: 'Provimento e posse: Estatuto SP (Lei 10.261/68), arts. 11, 13 e 46 a 50', keyword: 'provimento', refs: [{ law: SP.key, ranges: [{ from: 11, to: 11 }, { from: 13, to: 13 }, { from: 46, to: 50 }] }] },
      { title: 'Deveres: Estatuto SP (Lei 10.261/68), arts. 241 a 243', keyword: 'deveres', refs: [{ law: SP.key, ranges: [{ from: 241, to: 243 }] }] },
      { title: 'Disposições preliminares: Estatuto SP (Lei 10.261/68), arts. 1, 3 e 4', keyword: 'cargo público', refs: [{ law: SP.key, ranges: [{ from: 1, to: 1 }, { from: 3, to: 4 }] }] },
    ], required(), new Set([SP.key]), cite);
    expect(r.removed).toEqual([1]);
    expect(r.sessions[0]!.title).toBe('Provimento e posse: Lei SP 10.261/1968, arts. 11, 13, 46 a 47');
    expect(r.sessions[0]!.refs).toEqual([{ law: SP.key, ranges: [{ from: 11, to: 11 }, { from: 13, to: 13 }, { from: 46, to: 47 }] }]);
    expect(r.sessions[2]!.title).toBe('Disposições preliminares: Estatuto SP (Lei 10.261/68), arts. 1, 3 e 4'); // já batia
  });

  it('lei não estrita fica como veio; nunca esvazia a matéria', () => {
    const s = [{ title: 'Deveres: Estatuto SP, arts. 241 a 243', refs: [{ law: SP.key, ranges: [{ from: 241, to: 243 }] }] }];
    expect(trimToEdital(s, required(), new Set(), cite).sessions).toEqual(s);
    expect(trimToEdital(s, required(), new Set([SP.key]), cite).removed).toEqual([]);
  });

  it('artigo que faltou na mesma lei refaz a citação em vez de repetir a lei', () => {
    const r = fillArticleGaps(
      [{ title: 'Provimento: Estatuto SP (Lei 10.261/68), arts. 11, 13 e 14', topics: [1], refs: [{ law: SP.key, ranges: [{ from: 11, to: 11 }, { from: 13, to: 14 }] }] }],
      [{ law: SP.key, topic: 0, ranges: [{ from: 1, to: 1 }, { from: 3, to: 4 }] }], cite, { topicBase: 1 },
    );
    expect(r.sessions[0]!.title).toBe('Provimento: Lei SP 10.261/1968, arts. 1, 3 a 4, 11, 13 a 14');
  });
});
