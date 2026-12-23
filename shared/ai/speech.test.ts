import { describe, expect, it } from 'vitest';
import { commentAloud, guideSpeech, lawLineSpoken, lawSpeech, PAUSE, romanToInt, speechChunks, speechParts, spoken } from './speech.ts';

describe('leitura em voz alta', () => {
  it('fala abreviações e siglas por extenso', () => {
    expect(spoken('Nos termos do art. 5º, § 1º, da CF/88 c/c arts. 312 do CP')).toBe('Nos termos do artigo 5º, parágrafo 1º, da Constituição Federal combinado com artigos 312 do Código Penal');
    expect(spoken('CPP e CPC, **lei** nº 8.112')).toBe('Código de Processo Penal e Código de Processo Civil, lei número 8.112');
  });
  it('não confunde palavras comuns com abreviações', () => {
    expect(spoken('A arte e o partido, cc minúsculo')).toBe('A arte e o partido, cc minúsculo');
  });
  it('corta em trechos curtos sem perder texto', () => {
    const long = Array.from({ length: 30 }, (_, i) => `Frase número ${i} sobre o tema, com detalhes.`).join(' ');
    const chunks = speechChunks(long);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 220)).toBe(true);
    expect(chunks.join(' ')).toBe(long);
  });
  it('corta frase enorme sem pontuação', () => {
    const huge = 'palavra '.repeat(100).trim();
    const chunks = speechChunks(huge);
    expect(chunks.every((c) => c.length <= 220)).toBe(true);
    expect(chunks.join(' ')).toBe(huge);
  });
  it('corta texto sem nenhum espaço', () => {
    const chunks = speechChunks('x'.repeat(500));
    expect(chunks.every((c) => c.length <= 220)).toBe(true);
    expect(chunks.join('')).toBe('x'.repeat(500));
  });
  it('não separa número com ponto', () => {
    expect(speechChunks('A Lei 8.112 é federal.')).toEqual(['A Lei 8.112 é federal.']);
  });
  it('monta as seções na ordem da tela e omite as vazias', () => {
    const s = guideSpeech({
      titulo: 'Peculato', introducao: 'Intro.', secoes: [{ titulo: 'Conceito', texto: 'Texto.', exemplos: ['Caso.'] }],
      legislacao: [], pontos_banca: ['Cai.'], pegadinhas: [], resumo: [], perguntas: [{ pergunta: 'O quê?', resposta: 'Isso.' }],
    });
    expect(s.map((x) => x.key)).toEqual(['intro', 's0', 'banca', 'perguntas']);
    expect(s[1]!.chunks.join(' ')).toBe('Conceito. Texto. Um exemplo: Caso.');
    expect(s[3]!.chunks).toEqual(expect.arrayContaining(['Pergunta 1: O quê?', PAUSE, 'Isso.']));
    expect(s[3]!.chunks.at(-1)).toBe('Aqui termina a aula sobre Peculato.');
  });
  it('agrupa os trechos em partes de até 1000 caracteres sem perder texto', () => {
    const text = Array.from({ length: 80 }, (_, i) => `Frase número ${i} sobre o tema, com detalhes.`).join(' ');
    const [s] = guideSpeech({ titulo: 'T', introducao: text, secoes: [], legislacao: [], pontos_banca: [], pegadinhas: [], resumo: [], perguntas: [] });
    const parts = speechParts(s!);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 1000)).toBe(true);
    expect(parts.join(' ')).toBe(s!.chunks.join(' '));
  });
  it('a pausa fica sozinha numa parte', () => {
    expect(speechParts({ key: 'k', title: 't', chunks: ['A.', PAUSE, 'B.', 'C.'] })).toEqual(['A.', PAUSE, 'B. C.']);
  });
});

describe('apostila como aula falada', () => {
  const base = { titulo: 'T', introducao: 'I', secoes: [], legislacao: [], pontos_banca: [], pegadinhas: [], resumo: [], perguntas: [] };
  const said = (s: { chunks: string[] }) => s.chunks.map((c) => (c === PAUSE ? '|' : c)).join(' ');
  it('fala incisos em romano, teses e atalhos', () => {
    expect(spoken('CF, art. 5º, XI e incisos XVII a XX; RG 280/STF; Súmula 17/STJ; Ctrl + Enter; Ctrl+Shift; Layout > Quebras'))
      .toBe('Constituição Federal, artigo 5º, inciso 11 e incisos 17 a 20; Tema 280 do STF; Súmula 17 do STJ; Ctrl mais Enter; Ctrl mais Shift; Layout, Quebras');
  });
  it('questão sem as alternativas: pergunta, pausa, resposta certa e comentário sem as erradas', () => {
    const [q] = guideSpeech({ ...base, questoes: [{
      enunciado: 'Sobre a associação, assinale a alternativa correta.', alternativas: ['Exige autorização.', 'Independe de autorização.'], gabarito: 'B',
      comentario: 'A alternativa B traz o inciso XVIII. A A erra ao exigir autorização. Segundo o art. 5º, XIX, só o juiz dissolve.',
    }] }).filter((s) => s.key === 'questoes');
    const t = said(q!);
    expect(t).toContain('Questão 1. Sobre a associação, o que está certo? | Resposta: Independe de autorização. A resposta certa traz o inciso 18. Segundo o artigo 5º, inciso 19, só o juiz dissolve.');
    expect(t).not.toContain('Exige autorização');
  });
  it('enunciado incompleto é completado pela resposta; pedido da errada é avisado; certo ou errado', () => {
    const [q] = guideSpeech({ ...base, questoes: [
      { enunciado: 'Para inserir quebra de página, usa-se o atalho', alternativas: ['Ctrl + Home', 'Ctrl + Enter'], gabarito: 'B', comentario: 'Ctrl + Enter insere.' },
      { enunciado: 'Assinale a alternativa incorreta.', alternativas: ['X', 'Y'], gabarito: 'A', comentario: 'X está errada.' },
      { enunciado: 'A reunião depende de autorização.', alternativas: [], gabarito: 'E', comentario: 'Basta aviso.' },
    ] }).filter((s) => s.key === 'questoes');
    const t = said(q!);
    expect(t).toContain('Questão 1. Para inserir quebra de página, usa-se o atalho… | Resposta: Ctrl mais Enter.');
    expect(t).toContain('Questão 2. Qual afirmação está errada? | A errada é esta: X.');
    expect(t).toContain('Questão 3. Certo ou errado? A reunião depende de autorização. | Errado. Basta aviso.');
  });
  it('caso lido logo depois do parágrafo que ele aplica, sem as opções', () => {
    const caso = { apos: 1, tipo: 'parece_mas_nao' as const, enunciado: 'Pode?', opcoes: ['Sim', 'Não'], correta: 1, explicacao: 'Não pode. Por isso a alternativa certa é não.' };
    const s = guideSpeech({ ...base, secoes: [{ titulo: 'S', texto: 'Regra.\nOutra regra.', exemplos: [], casos: [caso] }] }).find((x) => x.key === 's0')!;
    expect(said(s)).toBe('S. Regra. Agora, um caso que parece, mas não é. Pode? | Resposta: Não. Não pode. Outra regra. Aqui termina a aula sobre T.');
  });
  it('quadro lido linha a linha com o nome das colunas', () => {
    const s = guideSpeech({ ...base, quadros: [{ titulo: 'Prazos', colunas: ['Quem', 'Prazo', 'Cabe dobro?'], linhas: [['MP', 'Dobro', 'Sim']] }] }).find((x) => x.key === 'q0')!;
    expect(said(s)).toBe('Quadro: Prazos. Quem: MP. Prazo: Dobro. Cabe dobro? Sim. Aqui termina a aula sobre T.');
  });
  it('comentário sem letra: só tira as frases sobre alternativas', () => {
    expect(commentAloud('Vale a regra. As alternativas que negam estão erradas.')).toBe('Vale a regra.');
  });
});

describe('revisão curta falada', () => {
  const base = { titulo: 'T', introducao: 'I', legislacao: [], pontos_banca: [], pegadinhas: [], resumo: [], perguntas: [] };
  const esquema = [{ topico: 'Espécies', itens: ['apropriação', 'desvio'] }];
  it('lê mapa mental, mnemônicos e gatilhos na revisão (sem seções)', () => {
    const keys = guideSpeech({ ...base, secoes: [], esquema, mnemonicos: [{ alvo: 'Requisitos', mnemonico: 'ABC', explicacao: 'A de…' }], gatilhos: [{ pista: 'posse do bem', resposta: 'peculato' }] }).map((s) => s.key);
    expect(keys).toEqual(['intro', 'mapa', 'mnemonicos', 'gatilhos']);
  });
  it('na completa, o mapa não é lido (as seções explicam)', () => {
    const keys = guideSpeech({ ...base, secoes: [{ titulo: 'S', texto: 'x', exemplos: [] }], esquema }).map((s) => s.key);
    expect(keys).not.toContain('mapa');
  });
});

describe('lei seca em voz alta', () => {
  const art = (over: Partial<{ id: string; label: string; heading: string; text: string; revoked: boolean }>) =>
    ({ id: 'a1', label: '121', heading: 'Título I › Capítulo I - Dos Crimes contra a Vida', text: 'Art. 121. Matar alguém:', revoked: false, ...over });
  it('converte algarismos romanos', () => {
    expect(['I', 'IV', 'IX', 'XIV', 'XL', 'XC', 'LXXVIII'].map(romanToInt)).toEqual([1, 4, 9, 14, 40, 90, 78]);
  });
  it('fala inciso e alínea e tira notas de alteração', () => {
    expect(lawLineSpoken('IV - à traição (Redação dada pela Lei nº 13.964, de 2019)')).toBe('Inciso 4: à traição.');
    expect(lawLineSpoken('b) motivo fútil;')).toBe('Alínea b: motivo fútil;');
    expect(lawLineSpoken('(Incluído pela Lei nº 1.234)')).toBe('');
  });
  it('um artigo por seção, anunciando o capítulo só quando muda', () => {
    const s = lawSpeech([art({}), art({ id: 'a2', label: '122', text: 'Art. 122. Induzir alguém\nI - por motivo egoístico' })]);
    expect(s.map((x) => x.key)).toEqual(['a1', 'a2']);
    expect(s[0]!.chunks.join(' ')).toBe('Capítulo I - Dos Crimes contra a Vida. artigo 121. Matar alguém:');
    expect(s[1]!.chunks.join(' ')).toBe('artigo 122. Induzir alguém. Inciso 1: por motivo egoístico.');
  });
  it('artigo revogado é só anunciado', () => {
    expect(lawSpeech([art({ revoked: true, text: 'Art. 121. (Revogado)' })])[0]!.chunks.join(' ')).toContain('artigo 121: revogado.');
  });
});
