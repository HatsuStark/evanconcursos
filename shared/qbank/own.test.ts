import { describe, expect, it } from 'vitest';
import { citesMissingText, lacksMark, lacksText, lacksVisual, ownHtml, ownQid, ownRows, type OwnExam } from './own.ts';

const q = (over: Partial<OwnExam['questoes'][number]> = {}): OwnExam['questoes'][number] => ({
  numero: 1, enunciado: 'Qual é a **capital**?', alternativas: [{ letra: 'A', texto: 'X' }, { letra: 'B', texto: 'Y' }], gabarito: 'B',
  anulada: false, texto_associado: null, depende_visual: false,
  classificacao: { materia: 'Geografia', assunto: 'Capitais', dificuldade: 4, desatualizada: false }, ...over,
});
const exam = (questoes: OwnExam['questoes']): OwnExam => ({
  prova: { banca: 'Fgv', orgao: 'TJ', cargo: 'Técnico', ano: 2024, formato: 'multipla escolha' },
  classificacao: { banca: 'FGV', carreiras: ['Jurídica'] }, textos: { T1: 'Texto <um> sobre a cidade\n\nsegundo parágrafo' }, questoes,
});

describe('banco próprio', () => {
  it('converte texto em HTML seguro com destaques e parágrafos', () => {
    expect(ownHtml('a <b> **forte**\nlinha\n\nnovo')).toBe('<p>a &lt;b&gt; <strong>forte</strong><br>linha</p><p>novo</p>');
  });

  it('converte negrito e itálico juntos e itálico simples, sem pegar asterisco solto', () => {
    expect(ownHtml('“***Estamos no ano de 2024.***”')).toBe('<p>“<strong><em>Estamos no ano de 2024.</em></strong>”</p>');
    expect(ownHtml('o *Aedes aegypti* e **forte**')).toBe('<p>o <em>Aedes aegypti</em> e <strong>forte</strong></p>');
    expect(ownHtml('2 * 3 * 4 e nota*')).toBe('<p>2 * 3 * 4 e nota*</p>');
  });

  it('lacksMark: alternativas iguais (formatação perdida) não têm como ser respondidas', () => {
    const alts = (...t: string[]) => t.map((texto) => ({ texto }));
    expect(lacksMark({ enunciado: '<p>A palavra será apresentada assim:</p>', alternativas: alts('<p>Brasil</p>', '<p>Brasil</p>', '<p>Brasil</p>') })).toBe(true);
    expect(lacksMark({ enunciado: '<p>A palavra será apresentada assim:</p>', alternativas: alts('<p>Brasil</p>', '<p><em>Brasil</em></p>') })).toBe(false);
    expect(lacksMark({ enunciado: '<p>A fórmula é</p>', alternativas: alts('<p>( );</p>', '<p>( ( ));</p>', '<p>( );</p>') })).toBe(true);
    // Erro de digitação da prova: duas iguais com texto ainda dá para responder.
    expect(lacksMark({ enunciado: '<p>Estão corretas</p>', alternativas: alts('<p>I e II.</p>', '<p>I e III.</p>', '<p>I e II.</p>', '<p>II e III.</p>') })).toBe(false);
  });

  it('ownRows tira a questão cujo gabarito tem alternativa gêmea', () => {
    const alts = [{ letra: 'A', texto: 'I e II.' }, { letra: 'B', texto: 'I e III.' }, { letra: 'C', texto: 'I e II.' }];
    expect(ownRows(exam([q({ enunciado: 'Estão corretas', alternativas: alts, gabarito: 'B' })]), (n) => `own-${n}`).rows).toHaveLength(1);
    const r = ownRows(exam([q({ enunciado: 'Estão corretas', alternativas: alts, gabarito: 'A' })]), (n) => `own-${n}`);
    expect(r.rows).toHaveLength(0);
    expect(r.dropped).toEqual(['own-1']);
  });

  it('tira o texto-base que vazou para questões de outra matéria ou fora da faixa declarada', () => {
    const lang = (materia: string) => ({ materia, assunto: 'x', dificuldade: 3, desatualizada: false });
    const e = exam([
      q({ numero: 9, enunciado: 'Según el texto, el hecho de no cuidar…', texto_associado: 'ST3', classificacao: lang('Língua Espanhola') }),
      q({ numero: 10, enunciado: 'El fragmento “Sin embargo” se podría…', texto_associado: 'ST3', classificacao: lang('Língua Espanhola') }),
      q({ numero: 11, enunciado: 'Um usuário, ao editar um documento no Google Docs…', texto_associado: 'ST3', classificacao: lang('Informática') }),
      q({ numero: 21, enunciado: 'Conforme dispõe o texto constitucional, assinale…', texto_associado: 'ST3', classificacao: lang('Direito Constitucional') }),
      q({ numero: 27, enunciado: 'Com base no texto, leia as afirmativas', texto_associado: 'T2', classificacao: lang('Atualidades e Conhecimentos Gerais') }),
      q({ numero: 28, enunciado: 'O autor afirma', texto_associado: 'T2', classificacao: lang('Língua Portuguesa') }),
      q({ numero: 29, enunciado: 'Assinale a alternativa correta.', texto_associado: 'T2', classificacao: lang('Direito Administrativo') }),
    ]);
    e.textos = {
      ST3: 'Lea el siguiente texto para responder a las preguntas **09** y **10**.\n\n5 formas de entrenar si andas con poco tiempo',
      T2: 'Campanha de vacinação começa na segunda-feira em todos os postos de saúde da cidade.',
    };
    const byNum = Object.fromEntries(ownRows(e, (n) => `own-${n}`).rows.map((r) => [r.qid, r.payload.textos.length]));
    expect(byNum).toEqual({ 'own-9': 1, 'own-10': 1, 'own-11': 0, 'own-21': 0, 'own-27': 1, 'own-28': 1, 'own-29': 0 });
  });

  it('gera linha no formato público, com banca e carreiras da classificação', () => {
    const { rows } = ownRows(exam([q({ texto_associado: 'T1' })]), (n) => `own-${n}`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ qid: 'own-1', materia: 'Geografia', assunto: 'Capitais', gabarito: 'B' });
    expect(rows[0]!.payload).toMatchObject({
      tipo: 'multipla escolha', dificuldade: 4, prova: { banca: 'FGV', ano: 2024 }, carreiras: ['Jurídica'], fonte: 'propria',
      textos: ['<p>Texto &lt;um&gt; sobre a cidade</p><p>segundo parágrafo</p>'], enunciado: '<p>Qual é a <strong>capital</strong>?</p>',
    });
  });

  it('certo/errado sem alternativas', () => {
    const { rows } = ownRows(exam([q({ alternativas: [], gabarito: 'e' })]), String);
    expect(rows[0]!.payload.tipo).toBe('certo e errado');
    expect(rows[0]!.gabarito).toBe('E');
  });

  it('descarta anulada, imagem, desatualizada, sem matéria e gabarito inválido', () => {
    const { rows, skipped } = ownRows(exam([
      q({ anulada: true }), q({ depende_visual: true }), q({ classificacao: undefined }), q({ gabarito: 'Z' }),
      q({ classificacao: { materia: 'Geografia', assunto: '', dificuldade: 3, desatualizada: true } }),
    ]), String);
    expect(rows).toEqual([]);
    expect(skipped).toEqual({ anulada: 1, imagem: 1, 'sem matéria': 1, gabarito: 1, desatualizada: 1 });
  });

  it('id estável sem dois-pontos', () => {
    const id = ownQid(() => 'abcdef0123456789ffff', 'prova-x', 3);
    expect(id).toBe('own-abcdef0123456789');
    expect(id).toMatch(/^[\w-]+$/);
  });

  it('descarta questão de interpretação que cita um texto que não veio', () => {
    const port = { materia: 'Língua Portuguesa', assunto: 'Interpretação de Texto', dificuldade: 3, desatualizada: false };
    const { rows, skipped, dropped } = ownRows(exam([
      q({ numero: 1, enunciado: 'O parágrafo final do texto permite concluir que a personagem optou por', classificacao: port }),
      q({ numero: 2, enunciado: 'O parágrafo final do texto permite concluir que a personagem optou por', classificacao: port, texto_associado: 'T1' }),
    ]), (n) => `own-${n}`);
    expect(rows.map((r) => r.qid)).toEqual(['own-2']);
    expect(skipped).toEqual({ 'sem texto': 1 });
    expect(dropped).toEqual(['own-1']);
  });

  it('só considera falta de texto em Português e quando o trecho não vem no enunciado', () => {
    expect(citesMissingText('A história narrada apresenta a personagem em uma situação de', 'Interpretação de Texto')).toBe(true);
    expect(citesMissingText('De acordo com o texto, o autor defende', 'Língua Portuguesa')).toBe(true);
    expect(citesMissingText('Segundo o texto constitucional, compete à União', 'Direito Constitucional')).toBe(false);
    expect(citesMissingText('No texto, o termo destacado em “casa velha” exerce', 'Língua Portuguesa')).toBe(false);
    expect(citesMissingText('Leia o texto a seguir e responda.', 'Língua Portuguesa')).toBe(false);
    expect(citesMissingText('Na redação oficial, o fecho do texto deve', 'Língua Portuguesa')).toBe(false);
  });

  it('pega as da Quest: quebra de linha do PDF, referente de termo citado e texto pelo código do Cebraspe', () => {
    expect(citesMissingText('Assinale a afirmação correta a respeito do conteúdo do\ntexto.', 'Língua Portuguesa')).toBe(true);
    expect(citesMissingText('No terceiro parágrafo do texto, o pronome “Isso” refere-se', 'Língua Portuguesa')).toBe(true);
    expect(citesMissingText('Sem prejuízo para os sentidos do texto CB1A1AAA, a expressão “e não” (l. 28 e 29) poderia ser substituída por', 'Língua Portuguesa')).toBe(true);
    expect(citesMissingText('A partir da leitura da tira, é correto afirmar que', 'Língua Portuguesa')).toBe(true);
    expect(citesMissingText('O humor dessa tirinha decorre', 'Interpretação de Texto')).toBe(true);
    expect(citesMissingText('No último quadrinho, a fala da personagem sugere', 'Língua Portuguesa')).toBe(true);
    expect(citesMissingText('A charge critica', 'Língua Portuguesa')).toBe(true);
    expect(citesMissingText('No poema, o eu lírico', 'Língua Portuguesa')).toBe(true);
    expect(citesMissingText('Considere a tira: “Por que os adultos ficam dizendo coisas?”. O humor decorre', 'Língua Portuguesa')).toBe(false);
    expect(citesMissingText('Assinale a alternativa em que a palavra “tira” está empregada no sentido de policial', 'Língua Portuguesa')).toBe(false);
    expect(citesMissingText('No que se refere à redação oficial, julgue o item. A linguagem deve ser clara para a compreensão do texto.', 'Língua Portuguesa')).toBe(false);
    expect(citesMissingText('Um dos microrganismos tinha cerca de 48.500 anos, o que o torna o vírus mais antigo já revivido até hoje. (L.15-17) No período acima, há', 'Língua Portuguesa')).toBe(false);
  });

  it('lacksText lê o HTML do payload e aceita anexo no lugar do texto', () => {
    const p = { enunciado: 'De acordo com as informações do texto, uma pessoa<br>imediatista', textos: [], anexos: [], materia: 'Língua Portuguesa' };
    expect(lacksText(p)).toBe(true);
    expect(lacksText({ ...p, textos: ['<p>Texto completo, com o trecho que a questão cita.</p>'] })).toBe(false);
    expect(lacksText({ ...p, anexos: ['https://x/tira.png'] })).toBe(false);
  });

  it('lacksMark: fala em termo destacado e nada vem marcado em lugar nenhum', () => {
    const p = { enunciado: '<p>No fragmento “A voracidade da acumulação...”, os termos destacados significam:</p>', alternativas: [{ texto: '<p>avidez</p>' }], textos: [], anexos: [] };
    expect(lacksMark(p)).toBe(true);
    expect(lacksMark({ ...p, enunciado: '<p>No fragmento “A <strong>voracidade</strong>...”, o termo destacado significa:</p>' })).toBe(false);
    expect(lacksMark({ ...p, alternativas: [{ texto: '<p>A <b>casa</b> caiu.</p>' }] })).toBe(false);
    expect(lacksMark({ ...p, textos: ['<p>A <u>voracidade</u></p>'] })).toBe(false);
    expect(lacksMark({ ...p, anexos: ['https://x/img.png'] })).toBe(false);
    expect(lacksMark({ ...p, enunciado: '<p>Qual é a capital?</p>' })).toBe(false);
  });

  it('lacksMark: comando genérico e alternativas que falam da palavra destacada sem marca', () => {
    const alt = (t: string) => ({ texto: `<p>Em “${t}” (1o parágrafo), a palavra destacada foi empregada em sentido figurado.</p>` });
    const p = { enunciado: '<p>Assinale a alternativa correta em relação ao sentido com que as palavras foram empregadas no texto.</p>', alternativas: [alt('o desenho da sociedade'), alt('uma <strong>encruzilhada</strong>')] };
    expect(lacksMark(p)).toBe(true);
    expect(lacksMark({ ...p, alternativas: [alt('o <b>desenho</b> da sociedade'), alt('uma <strong>encruzilhada</strong>')] })).toBe(false);
    expect(lacksMark({ ...p, alternativas: [{ texto: '<p>O servidor foi destacado para a função.</p>' }] })).toBe(false);
    expect(lacksMark({ ...p, enunciado: '<p>O emprego de aspas para destacar o trecho “Eu te amo” deve-se ao fato de que</p>' })).toBe(false);
  });
  it('lacksMark: marca em só parte das alternativas (negrito perdido nas outras)', () => {
    const p = { enunciado: '<p>Assinale a alternativa cuja palavra em destaque está em sentido figurado.</p>', textos: ['<p>Brincar é…</p>'], anexos: [],
      alternativas: [{ texto: '<p>“... uma dança espontânea...”</p>' }, { texto: '<p>“... suas <strong>habilidades</strong>...”</p>' }] };
    expect(lacksMark(p)).toBe(true);
    expect(lacksMark({ ...p, alternativas: [{ texto: '<p>uma <b>dança</b></p>' }, { texto: '<p>suas <strong>habilidades</strong></p>' }] })).toBe(false);
    expect(lacksMark({ ...p, textos: ['<p>uma <b>dança</b> espontânea</p>'] })).toBe(false);
  });

  it('ownRows descarta a que cita termo destacado sem marcar', () => {
    const exam: OwnExam = { prova: { banca: 'VUNESP', orgao: 'X', cargo: 'Y', ano: 2026, formato: 'me' }, questoes: [
      q({ numero: 1, enunciado: 'Os termos destacados em “a voracidade impeliu” significam:' }),
      q({ numero: 2, enunciado: 'Os termos destacados em “a **voracidade** **impeliu**” significam:' }),
    ] };
    const r = ownRows(exam, (n) => `own-${n}`);
    expect(r.rows.map((x) => x.qid)).toEqual(['own-2']);
    expect(r.skipped['sem destaque']).toBe(1);
    expect(r.dropped).toEqual(['own-1']);
  });

  it('marca que cobre o próprio comando é destaque deslocado: sai a marca e, sem outra, a questão', () => {
    const exam: OwnExam = { prova: { banca: 'IBFC', orgao: 'X', cargo: 'Y', ano: 2023, formato: 'me' }, questoes: [
      q({ numero: 1, enunciado: 'O emprego contribui **para efeitos. Em “O problema – um dos problemas”, os vocábulos destacados classificam-se como:**' }),
      q({ numero: 2, enunciado: 'Em “**O** problema – **um** dos problemas”, os vocábulos destacados classificam-se como:' }),
      q({ numero: 3, enunciado: '**Assinale a alternativa em que o termo destacado é adjetivo:**', alternativas: [{ letra: 'A', texto: 'casa **bela**' }, { letra: 'B', texto: 'dia **claro**' }], gabarito: 'A' }),
    ] };
    const r = ownRows(exam, (n) => `own-${n}`);
    expect(r.dropped).toEqual(['own-1']);
    expect(r.rows.map((x) => x.qid)).toEqual(['own-2', 'own-3']);
    expect(r.rows[1]!.payload.enunciado).toBe('<p>Assinale a alternativa em que o termo destacado é adjetivo:</p>');
  });
});

describe('texto associado que é só a fonte', () => {
  const base = { materia: 'Língua Portuguesa', anexos: [] as string[] };
  it('crédito sozinho não conta como texto', () => {
    expect(lacksText({ ...base, enunciado: 'A partir da leitura da tira, é correto afirmar que Calvin', textos: ['<p>(Disponível em: https://blogdoxandro.blogspot.com/2023/03/tiras-n17285-calvin-haroldo-bill.html.)</p>'] })).toBe(true);
    expect(lacksText({ ...base, enunciado: 'Assinale a alternativa que explica o efeito de humor da tira.', textos: ['<p>(Fernando Gonsales. https://www.instagram.com/p/DMcftWRuYzt/?img_index=5)</p>'] })).toBe(true);
  });
  it('transcrição com a fonte no fim continua valendo', () => {
    expect(lacksText({ ...base, enunciado: 'O humor dessa tira decorre', textos: ['<p>Tirinha da Mafalda: Susanita pergunta por que os adultos dizem coisas que a gente não entende.</p><p>(Quino. Mafalda. Disponível em: www.pinterest.com)</p>'] })).toBe(false);
  });
  it('editorial, pesquisa e dados apresentados sem texto', () => {
    expect(lacksText({ ...base, enunciado: 'As informações do editorial permitem inferir corretamente que', textos: [] })).toBe(true);
    expect(lacksText({ ...base, enunciado: 'Com base nos dados apresentados da pesquisa, conclui-se corretamente que', textos: [] })).toBe(true);
  });
});

describe('alternativas que localizam trechos do texto', () => {
  const base = { materia: 'Língua Portuguesa', textos: [] as string[], anexos: [] as string[] };
  const alts = (...t: string[]) => t.map((texto) => ({ texto }));
  it('bloqueia quando as alternativas citam parágrafo ou linha e o texto não veio', () => {
    expect(lacksText({ ...base, enunciado: 'Identifica-se emprego de termo(s) em sentido figurado na passagem:', alternativas: alts('... os interstícios dos relevos... (6º parágrafo)', 'Era aquele homem... (2º parágrafo)') })).toBe(true);
    expect(lacksText({ ...base, enunciado: 'No texto, identifica-se uma relação de coesão entre as seguintes expressões:', alternativas: alts('povo exímio – os portugueses (5º parágrafo)') })).toBe(true);
    expect(lacksText({ ...base, enunciado: 'O termo destacado retoma', alternativas: alts('a cidade (l. 12)') })).toBe(true);
  });
  it('não bloqueia com o texto presente, fora de Português ou sem citação de trecho', () => {
    expect(lacksText({ ...base, textos: ['<p>Era aquele homem de barbas longas e brancas que tocava o sino da torre.</p>'], enunciado: 'Há sentido figurado em:', alternativas: alts('... homem de barbas... (2º parágrafo)') })).toBe(false);
    expect(lacksText({ ...base, materia: 'Direito Constitucional', enunciado: 'Segundo a CF:', alternativas: alts('art. 5º (1º parágrafo)') })).toBe(false);
    expect(lacksText({ ...base, enunciado: 'Assinale a frase com crase correta:', alternativas: alts('Vou à escola.', 'Refiro-me a ela.') })).toBe(false);
  });
});

describe('imagem que não veio (lacksVisual)', () => {
  const base = { materia: 'Interpretação de Texto', textos: [] as string[], anexos: [] as string[] };
  it('bloqueia charge, tira e elementos não verbais sem imagem nem transcrição', () => {
    expect(lacksVisual({ ...base, enunciado: '<p>Considerando-se os elementos verbais e não verbais, conclui-se, corretamente, que a fala da mulher deve ser entendida como uma</p>' })).toBe(true);
    expect(lacksVisual({ ...base, enunciado: '<p>A informação comum à charge e ao texto diz respeito</p>', textos: ['<p>Pesquisadores da UFRJ anunciaram a descoberta do vírus mayaro, no Estado do Rio.</p>'] })).toBe(true);
    expect(lacksVisual({ ...base, enunciado: '<p>Leia a tira. (Fernando Gonsales) Na tira, os termos “metamorfose” e “decepção” significam</p>', textos: ['<p>As tecnologias de segurança digital por meio de biometria estão evoluindo.</p>'] })).toBe(true);
    expect(lacksVisual({ ...base, materia: 'Matemática', enunciado: '<p>Considere um cilindro de 12 metros, conforme a imagem abaixo.</p>' })).toBe(true);
    expect(lacksText({ ...base, enunciado: '<p>A informação comum à charge e ao texto diz respeito</p>', textos: ['<p>Notícia longa sobre o vírus.</p>'] })).toBe(true);
  });
  it('libera com anexo, <img>, transcrição da imagem, tabela ou fala citada', () => {
    const e = '<p>A informação comum à charge e ao texto diz respeito</p>';
    expect(lacksVisual({ ...base, enunciado: e, anexos: ['https://x/charge.png'] })).toBe(false);
    expect(lacksVisual({ ...base, enunciado: `${e}<img src="x">` })).toBe(false);
    expect(lacksVisual({ ...base, enunciado: e, textos: ['<p>[Charge: um mosquito diz ao outro...]</p>'] })).toBe(false);
    expect(lacksVisual({ ...base, enunciado: e, textos: ['<p>Tirinha da Mafalda: Susanita pergunta.</p>'] })).toBe(false);
    expect(lacksVisual({ ...base, materia: 'Informática', enunciado: '<p>Observe a planilha na figura a seguir.</p><p>| | A | B |<br>|---|---|---|</p>' })).toBe(false);
    expect(lacksVisual({ ...base, materia: 'Língua Portuguesa', enunciado: '<p>Na frase do primeiro quadrinho “Eu sou viciado em internet. O que o senhor me recomenda?”, passando-se as formas verbais</p>' })).toBe(false);
  });
  it('não confunde com o assunto: gênero, verbo, figura de linguagem, obra citada', () => {
    const lp = { ...base, materia: 'Língua Portuguesa' };
    expect(lacksVisual({ ...lp, enunciado: '<p>Narração: contar uma história, uma piada, uma história em quadrinhos.</p>' })).toBe(false);
    expect(lacksVisual({ ...lp, enunciado: '<p>Para a autora, a habilidade de comunicação não verbal advém de um período anterior.</p>', textos: ['<p>texto</p>'] })).toBe(false);
    expect(lacksVisual({ ...lp, enunciado: '<p>Correlacione as colunas de acordo com a figura de linguagem predominante.</p>' })).toBe(false);
    expect(lacksVisual({ ...base, materia: 'Direito Constitucional', enunciado: '<p>Para o professor, na obra acima citada, a noção de poder</p>' })).toBe(false);
    expect(lacksVisual({ ...base, materia: 'Direito Processual Penal', enunciado: '<p>Pedro reconheceu a pessoa da fotografia apresentada.</p>' })).toBe(false);
  });
});

describe('fala da tira sem texto', () => {
  it('"na fala do segundo mosquito" sem texto-base', () => {
    expect(citesMissingText('Na fala do segundo mosquito, a expressão Pois é indica uma', 'Interpretação de Texto')).toBe(true);
  });
});

describe('linguagem verbal e não verbal', () => {
  it('comando que manda considerar a linguagem não verbal sem imagem', () => {
    expect(lacksVisual({ enunciado: '<p>Considerando a linguagem verbal e a não verbal, é correto afirmar:</p>', materia: 'Língua Portuguesa', textos: [], anexos: [] })).toBe(true);
  });
});
