import { describe, expect, it } from 'vitest';
import { CLOZE_BLANK, MAX_CARDS, allReviewCards, cardWords, clozeOf, sameCard, trapAsTrueFalse, asksRecall, buildReviewDeck, emptyMemory, rememberAnswers, suggestVerdict, type ReviewSheet } from './review-cards.ts';

const sheet: ReviewSheet = {
  perguntas: [{ pergunta: 'Pena do peculato?', resposta: 'Reclusão de 2 a 12 anos e multa.' }],
  gatilhos: [
    { pista: 'Sem a posse, subtrai valendo-se do cargo', resposta: 'Peculato-furto' },
    { pista: 'Recebeu por erro de outrem', resposta: 'Peculato mediante erro de outrem' },
  ],
  mnemonicos: [{ alvo: 'Modalidades', mnemonico: 'ADFC', explicacao: 'Apropriação, Desvio, Furto, Culposo' }],
  memorizar: ['Reparação antes da sentença irrecorrível extingue a punibilidade.', 'Depois, reduz pela metade.'],
  pegadinhas: ['Troca sentença irrecorrível por recebimento da denúncia.'],
};

describe('review cards', () => {
  it('turns every item into a card with stable ids', () => {
    const a = allReviewCards(sheet), b = allReviewCards(structuredClone(sheet));
    expect(a).toHaveLength(7);
    expect(a.map((c) => c.id)).toEqual(b.map((c) => c.id));
    expect(new Set(a.map((c) => c.id)).size).toBe(7);
  });

  it('skips empty items', () => {
    expect(allReviewCards({ perguntas: [{ pergunta: ' ', resposta: 'x' }], memorizar: ['', '  '] })).toEqual([]);
  });

  it('puts a reading card after every two recall cards', () => {
    const types = buildReviewDeck(sheet).cards.map((c) => (asksRecall(c.type) ? 'a' : 'r')).join('');
    expect(types).toBe('aaraara');
  });

  it('drops known cards, puts missed first and prefers unread reading cards', () => {
    const all = allReviewCards(sheet);
    const cue1 = all.find((c) => c.front.startsWith('Sem a posse'))!, rec = all.find((c) => c.type === 'recall')!, memo1 = all.find((c) => c.type === 'memo')!;
    const mem = rememberAnswers(emptyMemory(), { [cue1.id]: 'know', [rec.id]: 'again', [memo1.id]: 'read' });
    const { cards, restarted } = buildReviewDeck(sheet, mem);
    expect(restarted).toBe(false);
    expect(cards.map((c) => c.id)).not.toContain(cue1.id);
    expect(cards[0]!.id).toBe(rec.id);
    expect(cards.filter((c) => !asksRecall(c.type)).at(-1)!.id).toBe(memo1.id);
  });

  it('restarts the whole deck when everything is known', () => {
    const all = allReviewCards(sheet);
    const mem = rememberAnswers(emptyMemory(), Object.fromEntries(all.filter((c) => asksRecall(c.type)).map((c) => [c.id, 'know' as const])));
    const deck = buildReviewDeck(sheet, mem);
    expect(deck.restarted).toBe(true);
    expect(deck.cards.filter((c) => asksRecall(c.type))).toHaveLength(5);
    expect(rememberAnswers(mem, {}, true).known).toEqual([]);
  });

  it('caps the deck size', () => {
    const big: ReviewSheet = { gatilhos: Array.from({ length: 30 }, (_, i) => ({ pista: `p${i}`, resposta: `r${i}` })), memorizar: Array.from({ length: 10 }, (_, i) => `m${i}`) };
    expect(buildReviewDeck(big).cards).toHaveLength(MAX_CARDS);
  });

  it('blanks the number, fraction or highlighted term to memorize', () => {
    expect(clozeOf('Pena: reclusão de 2 a 12 anos, e multa.')).toEqual({ front: `Pena: reclusão de ${CLOZE_BLANK}, e multa.`, back: 'Pena: reclusão de **2 a 12 anos**, e multa.' });
    expect(clozeOf('Prazo de 15 dias úteis para contestar (art. 335).')?.front).toBe(`Prazo de ${CLOZE_BLANK} para contestar (art. 335).`);
    expect(clozeOf('Emenda exige três quintos dos votos, em dois turnos.')?.back).toContain('**três quintos**');
    expect(clozeOf('Quórum: maioria absoluta dos membros.')?.back).toContain('**maioria absoluta**');
    expect(clozeOf('Depois, reduz a pena pela metade.')?.front).toBe(`Depois, reduz a pena pela ${CLOZE_BLANK}.`);
    expect(clozeOf('A citação é **pessoal** em regra.')).toEqual({ front: `A citação é ${CLOZE_BLANK} em regra.`, back: 'A citação é **pessoal** em regra.' });
    expect(clozeOf('Lei 8.112/90, art. 5º: requisitos para o cargo.')).toBeNull();
    expect(clozeOf('Representação irretratável após a denúncia.')).toBeNull();
  });

  it('turns memorize items with something to blank into recall cards', () => {
    const types = allReviewCards(sheet).map((c) => c.type);
    expect(types.filter((t) => t === 'cloze')).toHaveLength(1);
    expect(types.filter((t) => t === 'memo')).toHaveLength(1);
  });

  it('suggests a verdict from the score', () => {
    expect(suggestVerdict(4, 5)).toBe('lembrei');
    expect(suggestVerdict(3, 5)).toBe('parcial');
    expect(suggestVerdict(2, 5)).toBe('esqueci');
    expect(suggestVerdict(0, 0)).toBe('lembrei');
  });
  it('com ficha: cartões da ficha primeiro (julgue, pegadinha, distinção, exemplo, lacunas dos blocos), síntese como leitura', () => {
    const ficha = {
      subtitulo: 's', conceito_chave: 'c', icone: 'lei' as const,
      blocos: [{ titulo: 'Registro de ponto', icone: 'pessoa' as const, itens: ['Registro **biométrico** na entrada', 'Sem destaque nenhum'] }],
      sintese: 'A + B → C', como_cai: { afirmacao: 'Pode ceder a senha.', explicacao: 'É vedado (art. 49).', gabarito: 'Errado' as const },
      distincao: { termos: 'A × B', explicacao: 'diferença' }, exemplo: { situacao: 'Esqueceu o ponto.', solucao: 'Não pode.' },
      pegadinha: { frase: '"Ponto por assinatura."', explicacao: 'Exige biometria.' }, passo_mental: [], para_fixar: [],
    };
    const all = allReviewCards({ ficha, gatilhos: [{ pista: 'P?', resposta: 'R.' }] });
    expect(all.slice(0, 3).map((c) => c.label)).toEqual(['Como cai na questão', 'Registro de ponto', undefined]);
    expect(all[0]!.back).toBe('**Errado.** É vedado (art. 49).');
    expect(all.find((c) => c.type === 'cloze')!.front).toBe(`Registro ${CLOZE_BLANK} na entrada`);
    expect(all.map((c) => c.label)).toEqual(expect.arrayContaining(['Pegadinha', 'Distinção essencial', 'Exemplo curto', 'Síntese']));
    expect(all.at(-1)).toMatchObject({ type: 'memo', label: 'Síntese' });
    expect(all.filter((c) => c.label === 'Registro de ponto')).toHaveLength(1);
  });
  it('com ficha: sai o cartão das listas antigas que repete um da ficha, e a nota da IA sobre o material', () => {
    const ficha = {
      subtitulo: 's', conceito_chave: 'c', icone: 'lei' as const,
      blocos: [{ titulo: 'Conceito de posse', icone: 'pessoa' as const, itens: ['**Posse** é o ato que investe o cidadão em cargo público (art. 46).'] }],
      sintese: 'POSSE → EXERCÍCIO', como_cai: { afirmacao: 'Posse e exercício são o mesmo ato.', explicacao: 'A posse investe no cargo; o exercício é assumir as atribuições.', gabarito: 'Errado' as const },
      distincao: { termos: '', explicacao: '' }, exemplo: { situacao: '', solucao: '' },
      pegadinha: { frase: '', explicacao: '' }, passo_mental: [], para_fixar: [],
    };
    const all = allReviewCards({
      ficha,
      perguntas: [{ pergunta: 'Qual ato investe o cidadão em cargo público?', resposta: 'A posse, que investe o cidadão em cargo público (art. 46).' }, { pergunta: 'Quem comunica o início do exercício?', resposta: 'O chefe da repartição.' }],
      memorizar: ['Posse é o ato que investe o cidadão em cargo público (art. 46)'],
      pegadinhas: ['Competência para dar posse: não consta nos trechos fornecidos, não afirmar como regra.'],
    });
    expect(all.map((c) => c.front)).toEqual(expect.arrayContaining(['Quem comunica o início do exercício?']));
    expect(all.filter((c) => /investe o cidadão/.test(c.front + (c.back ?? '')))).toHaveLength(1);
    expect(all.some((c) => /trechos fornecidos/.test(c.front))).toBe(false);
  });
  it('cartões parecidos: 60% das palavras do menor', () => {
    expect(sameCard(cardWords({ front: 'Qual ato investe o cidadão em cargo público?' }), cardWords({ front: 'Posse é o ato que investe o cidadão em cargo público' }))).toBe(true);
    expect(sameCard(cardWords({ front: 'Prazo para tomar posse' }), cardWords({ front: 'Requisitos da aposentadoria compulsória por idade' }))).toBe(false);
  });
  it('pegadinha entre aspas vira certo ou errado; dica geral continua de leitura', () => {
    expect(trapAsTrueFalse('"A ação penal é sempre pública": errado, a lei pode declarar a ação privativa do ofendido (CP, art. 100).'))
      .toEqual({ claim: 'A ação penal é sempre pública', why: 'A lei pode declarar a ação privativa do ofendido (CP, art. 100).' });
    expect(trapAsTrueFalse('“O perdão pode ser concedido depois do trânsito em julgado.” Errado: não é admissível (CP, art. 106, § 2º).'))
      .toEqual({ claim: 'O perdão pode ser concedido depois do trânsito em julgado', why: 'Não é admissível (CP, art. 106, § 2º).' });
    expect(trapAsTrueFalse('Opinião do autor apresentada como fato comprovado no texto')).toBeNull();
    const all = allReviewCards({ pegadinhas: ['"Ctrl+S serve para negrito": Ctrl+S é salvar; o negrito é Ctrl+B'] });
    expect(all).toEqual([expect.objectContaining({ type: 'recall', front: 'Julgue: Ctrl+S serve para negrito.', answer: 'Errado', back: '**Errado.** Ctrl+S é salvar; o negrito é Ctrl+B' })]);
  });
  it('no baralho, certo ou errado e lacunas antes das perguntas abertas (o não lembrado continua primeiro)', () => {
    const sheet: ReviewSheet = {
      perguntas: [{ pergunta: 'Pergunta aberta um?', resposta: 'Resposta.' }, { pergunta: 'Pergunta aberta dois?', resposta: 'Outra.' }],
      memorizar: ['O prazo é de **15 dias úteis** para recorrer'],
      pegadinhas: ['"Ação penal é sempre pública": errado, há ação privada'],
    };
    const deck = buildReviewDeck(sheet).cards;
    expect(deck.slice(0, 2).every((c) => !!c.answer || c.type === 'cloze')).toBe(true);
    const open = deck.find((c) => c.front === 'Pergunta aberta dois?')!;
    expect(buildReviewDeck(sheet, { known: [], missed: [open.id], seen: [] }).cards[0]!.id).toBe(open.id);
  });
});
