// Como cada banca cobra lei, medido em 13,7 mil questões reais de Direito e Legislação do banco próprio (FGV 7.528,
// CEBRASPE 4.962, VUNESP 944, FCC 324) e lido em amostras de provas de 2021 a 2026. As questões da IA seguem o molde da
// banca do edital: formato do enunciado, comando, forma das alternativas e o jeito de juntar mais de um dispositivo.
// Medições (enunciado médio / alternativa média / caso com personagem): FGV 460 / 100 / 1 em 4; VUNESP 290 / 115 / 1 em 4;
// FCC 270 / 115 / 1 em 6, afirmativas I-II-III em 1 de 10; CEBRASPE 300 / 70, 78% certo ou errado.
// Nenhuma das quatro cita número de artigo no enunciado (menos de 10%): cita a lei pelo nome ("nos termos da Lei nº
// 8.112/1990"). A combinação de dispositivos aparece na forma, não na citação: o caso com dois pontos (FGV), as
// afirmativas ou lacunas tiradas de dispositivos diferentes (FCC, FGV), o item que junta regra e exceção (CEBRASPE).
import { normalizeText } from '../ai/notice.ts';

export type BancaStyle = 'fgv' | 'vunesp' | 'fcc' | 'cebraspe' | 'geral';

export function bancaStyle(banca: string): BancaStyle {
  const b = normalizeText(banca);
  if (/\bfgv\b|getulio vargas/.test(b)) return 'fgv';
  if (/\bvunesp\b/.test(b)) return 'vunesp';
  if (/\bfcc\b|carlos chagas/.test(b)) return 'fcc';
  if (/\bcebraspe\b|\bcespe\b/.test(b)) return 'cebraspe';
  return 'geral';
}

// Molde de cada banca, com exemplos curtos de comando tirados das provas (só a forma; o conteúdo vem das fontes).
const STYLES: Record<Exclude<BancaStyle, 'geral'>, { multipla: string; certo?: string; combina: string }> = {
  fgv: {
    multipla: `- Maioria das questões em caso concreto longo (3 a 6 frases): personagens com nome próprio (Maria, servidora…; João, presidente da autarquia…) e entes genéricos ("Município Alfa", "Sociedade Beta", "Estado Alfa"). O servidor do cargo é personagem quando a situação cabe nas atribuições dele.
- Comando no fim, como na FGV: "Considerando a situação hipotética e as disposições da Lei nº …, é correto afirmar que:", "Nesse cenário, … concluiu, corretamente, que", "À luz da Lei nº …, …".
- Alternativas que continuam o comando: começam com letra minúscula e terminam com ponto e vírgula (a última com ponto). Estrutura paralela: as cinco seguem o mesmo molde e mudam um ou dois elementos (ex.: "objetiva, admitindo…" × "objetiva, não admitindo…" × "subjetiva, admitindo…").
- Uma questão do lote pode ser de afirmativas (I a IV) sobre o caso ou sobre a lei, com "está correto o que se afirma em" e alternativas como "I e III, apenas.".
- Sem comando negativo (INCORRETA, EXCETO).`,
    combina: 'caso com dois pontos de dispositivos diferentes (ex.: a validade do contrato e o uso da imagem; a regra da CLT e a da Constituição): a alternativa certa acerta os dois, e cada distrator acerta um e erra o outro; ou afirmativas I a IV tiradas de dispositivos diferentes.',
  },
  vunesp: {
    multipla: `- Metade em situação hipotética curta (2 a 4 frases, personagem com nome próprio), fechada por "Com base na situação hipotética e no disposto na Lei nº …, é correto afirmar que" ou "Nessa situação hipotética, considerando o disposto na Lei nº …, é correto afirmar que [personagem]".
- A outra metade cobra a letra da lei: o enunciado reproduz o começo de um dispositivo e as alternativas o completam (ex.: "… o encaminhamento aos pais ou responsável, mediante termo de" → "responsabilidade."), ou pede o inciso que falta numa lista, ou "De acordo com a Lei nº …, assinale a alternativa correta acerca de …".
- Alternativas são frases completas, com ponto final. O distrator troca a autoridade competente, o prazo, a condição ou o alcance da regra.
- Comando negativo raro.`,
    combina: 'situação hipotética em que a resposta depende da regra de um dispositivo e da exceção ou condição de outro (ex.: os efeitos da absolvição criminal na ação de improbidade); ou alternativas que misturam a regra certa de um dispositivo com o detalhe de outro.',
  },
  fcc: {
    multipla: `- Enunciados curtos e literais, em três formas que se alternam no lote:
  (1) "Considere:" ou "Sobre …, considere:" seguido de afirmativas I, II, III (às vezes IV), e o comando "Está correto o que se afirma APENAS em", com alternativas como "I e II." e "III.";
  (2) lacunas no enunciado marcadas ...I... e ...II..., com "As lacunas I e II se preenchem, correta e respectivamente, com", e alternativas "deverá obter a concordância dos empregados – 15 dias";
  (3) direta: "Segundo a Lei nº …, [instituto] é medida que pode ser aplicada", completada pelas alternativas.
- Caso, quando há, é curto (2 ou 3 frases, nomes de pessoas e empresas fictícias) e pede um prazo, um valor, um percentual ou o instituto exato.
- Cobra o texto da lei ao pé da letra: prazos, quóruns, percentuais, competências e quem pode o quê.
- Comando negativo raro; quando houver, em maiúsculas.`,
    combina: 'afirmativas I, II e III, cada uma de um dispositivo diferente do tema; ou lacunas I e II preenchidas por dois dispositivos diferentes (a conduta de um artigo e o prazo de outro).',
  },
  cebraspe: {
    multipla: `- Situação hipotética curta (personagens com nome próprio) seguida de "Nessa situação hipotética, conforme a Constituição Federal de 1988, …" ou "Nessa situação hipotética, de acordo com o previsto expressamente na lei …, …"; ou direta: "Em relação a …, …".
- Alternativas curtas (uma linha), completando o comando.`,
    certo: `- Cada questão é um item para julgar, como no CEBRASPE: o comando de abertura ("Com base na Lei nº …, julgue o item a seguir.", "Acerca de …, julgue o item que se segue.") e, depois, uma afirmação de uma ou duas frases.
- Parte dos itens começa por situação hipotética curta e termina em "Nessa situação, …" com a afirmação a julgar.
- O item errado parte do texto da lei e troca um detalhe: a competência ("privativamente", "exclusivamente"), o prazo, a extensão da regra (generaliza o que é exceção ou restringe o que é geral) ou a consequência.`,
    combina: 'item que junta a regra de um dispositivo e a exceção ou o efeito de outro (ex.: as sanções da lei alcançam também entidade privada com benefício fiscal), certo só se as duas partes estiverem certas.',
  },
};

// Fora de lei (medido nas mesmas provas: Português 7,2 mil, Matemática e Raciocínio 3,5 mil, Informática 3,5 mil).
// Português: VUNESP, FCC e CEBRASPE fazem 85% a 97% das questões sobre um texto longo (1.700 a 2.500 caracteres). A v7 dava
// ao lote um texto original compartilhado; a v8 troca por um trecho curto dentro de cada questão (pedido do produto: mais
// dinâmico para responder, sem ler um texto longo antes), mantendo os comandos e os tipos de análise de cada banca. A FGV
// usa só 28% de texto e prefere frases soltas.
// Informática fica separada da receita prática (limpeza, primeiros socorros), que não tem molde de banca.
export type StyleKind = 'lei' | 'lingua' | 'calculo' | 'info' | 'pratica';
const OTHER: Record<Exclude<BancaStyle, 'geral'>, Partial<Record<'lingua' | 'calculo' | 'info', { multipla: string; certo?: string; trecho?: true }>>> = {
  fgv: {
    lingua: { multipla: `- Questões sem texto-base, sobre frases curtas: "Assinale a frase em que …", "Todas as frases a seguir … Assinale a frase em que …", com cada alternativa sendo uma frase completa (às vezes de autor conhecido, de domínio público, ou escrita por você) e, quando pedir, a análise depois de uma barra ("… / Modo.").
- Também cobra argumentação e semântica: falácias num argumento entre aspas, tipos de definição, valores semânticos de preposições e conectivos, reescrita que mantém ou altera o sentido.` },
    calculo: { multipla: `- Problema curto e direto (1 a 3 frases), sem história longa: "Considere as 6 letras da palavra MACAPA. O número de maneiras … é:", com a pergunta terminando em dois-pontos.
- Alternativas só com o resultado, curtas, em ordem crescente e com ponto e vírgula (a última com ponto): "6;", "12;", "16;", "24;", "48.".
- Cobra a ideia que destrava o problema (combinatória com restrição, probabilidade condicional, porcentagem sucessiva), não conta longa.` },
    info: { multipla: `- Caso com um analista ou servidor do órgão (nome próprio: "O analista João está …", "Ana administra …") numa tarefa técnica, terminando em comando com dois-pontos ("Ana deve verificar o status do:").
- Alternativas curtas, só o termo técnico (ferramenta, comando, protocolo, recurso), terminando com ponto e vírgula (a última com ponto); os distratores são termos vizinhos do mesmo ecossistema (kubectl × kubelet × kube-scheduler).` },
  },
  vunesp: {
    lingua: { trecho: true, multipla: `- Cada questão traz o próprio trecho e cobra a leitura ou a gramática dele: "A partir da leitura do trecho, é correto afirmar que o autor", "No trecho, …", e as de gramática apontam a passagem entre aspas: "Em “… pode ser admirável, mas …”, a vírgula é opcional.".
- Uma questão do lote pode ser de frase isolada com lacunas "_____" e o comando "Assinale a alternativa que, correta e respectivamente, completa as lacunas da frase, segundo a norma-padrão", alternativas "a ... à ... à".
- Alternativas são frases completas, com ponto final.` },
    calculo: { multipla: `- Problema de situação do dia a dia (comerciante, servidor, gari, compras, escala de trabalho) em 2 a 4 frases, que exige dois ou três passos (porcentagem sobre porcentagem, regra de três, proporção, área).
- Comando que termina em "é igual a" ou "será"; alternativas com o valor e a unidade, em ordem crescente e com ponto final: "R$ 420,00.", "8 horas.".` },
    info: { multipla: `- Situação de um usuário com o programa e a versão nomeados e "em sua configuração padrão" (MS-Windows 11, MS-Excel 2016, MS-Word, Microsoft Teams): o que ele fez e o que aparece; quando é planilha, mostre as células numa tabela em texto (linhas e colunas com valores).
- Comando "Assinale a alternativa que contém a fórmula que …", "Essa funcionalidade é encontrada na opção:", "é correto afirmar que"; alternativas com o nome exato da opção, menu, atalho ou fórmula (=SOMARPRODUTO(B2:B5;C2:C5)).` },
  },
  fcc: {
    lingua: { trecho: true, multipla: `- Cada questão traz o próprio trecho, com a palavra ou a expressão analisada entre **duplo asterisco**: "O termo destacado pode ser substituído, sem prejuízo para o sentido do trecho, por:" (alternativas de uma palavra), "Os pronomes destacados referem-se, respectivamente, a" (alternativas “serviço” e “Capeta”.), "O verbo destacado deve sua flexão ao termo destacado em:" (alternativas são passagens do trecho).
- Comandos curtos e alternativas curtas (uma palavra a uma linha).` },
    calculo: { multipla: `- Raciocínio lógico com personagens: ordenação ("Rafael é mais velho do que Verônica, Jairo …. A lista ordenada, do mais jovem ao mais velho, é:"), associação (três pessoas, seis escolhas, pistas) e problema de 1º grau com números redondos.
- Alternativas são as listas ou as afirmações completas ("Pedro escolheu Menta."); a resposta sai das pistas, sem conta longa.` },
  },
  cebraspe: {
    lingua: { trecho: true, multipla: `- Cada questão traz o próprio trecho e aponta a passagem analisada entre aspas.`,
      certo: `- Itens sobre um trecho, como no CEBRASPE: o trecho, o comando "Julgue o item a seguir, relativo aos aspectos linguísticos do trecho." ou "Julgue o item seguinte, a respeito das ideias do trecho." e uma afirmação que aponta a passagem ("Na estrutura “tenham sido desenvolvidos”, …").
- Tipos: reescrita ou supressão "sem prejuízo da correção gramatical (e dos sentidos) do trecho", justificativa de concordância ou de vírgula, referente, inferência ("Depreende-se do trecho que …").` },
    calculo: { multipla: `- Situação com dados (uma amostra, uma tabela em texto, uma proposição) seguida de "Nessa situação, …".`,
      certo: `- Uma situação hipotética com dados (valores de uma amostra, quartis, uma proposição simbólica) e itens a julgar: "Com base na situação hipotética precedente, julgue o item que se segue." e a afirmação ("A moda dos valores da amostra é igual a R$ 47 mil.").
- Em lógica, a tradução simbólica de uma frase com quantificadores ou conectivos, ou a equivalência e a negação.` },
    info: { multipla: `- "Em relação a …, …" com alternativas de uma linha.`,
      certo: `- O comando "Julgue o item a seguir, a respeito de …" e uma afirmação técnica de uma ou duas frases; quando for planilha, mostre as células numa tabela em texto e afirme o resultado de uma fórmula ("Se for digitada a fórmula =CONT.VALORES(B3:E6) na célula B8, o resultado será 12.").` },
  },
};

// Português no molde da banca que cobra sobre texto: cada questão traz o próprio trecho.
export const needsTrecho = (style: BancaStyle, kind: StyleKind) => kind === 'lingua' && style !== 'geral' && !!OTHER[style].lingua?.trecho;

// Bloco do prompt com o molde da banca e a exigência de combinar dispositivos. `combine`: quantas questões do lote juntam
// dois dispositivos (0 quando o tema não tem dois dispositivos para juntar).
export function styleBlock(style: BancaStyle, ce: boolean, combine: number, kind: StyleKind = 'lei') {
  if (style === 'geral' || kind === 'pratica') {
    return combine ? `- Combinação de dispositivos: pelo menos ${combine} questões do lote exigem juntar dois dispositivos diferentes das fontes para chegar à resposta: caso concreto cuja resposta depende de dois dispositivos (a regra de um e a exceção, o prazo ou a consequência de outro), ou afirmativas tiradas de dispositivos diferentes. Nessas, liste os dois em "dispositivos".` : '';
  }
  if (kind !== 'lei') {
    const o = OTHER[style][kind];
    if (!o) return '';
    return `Como a banca cobra (siga este molde; onde ele diferir da receita acima, vale o molde):\n${ce && o.certo ? o.certo : o.multipla}${needsTrecho(style, kind) ? `
- Trecho: cada questão abre com um trecho original seu (crônica, artigo de opinião ou reportagem), de 2 a 5 frases (300 a 600 caracteres), em parágrafo próprio, antes do comando; trechos diferentes entre as questões do lote, com a construção que a questão analisa. Toda passagem citada no comando ou nas alternativas tem de estar no trecho, palavra por palavra. Não fale em "texto" nem em parágrafos: a questão se responde só com o trecho.` : ''}`;
  }
  const s = STYLES[style];
  return [
    `Como a banca cobra (siga este molde):\n${ce && s.certo ? s.certo : s.multipla}`,
    combine ? `- Combinação de dispositivos: pelo menos ${combine} questões do lote exigem juntar dois dispositivos diferentes das fontes para chegar à resposta, na forma da banca: ${s.combina} Nessas, liste os dois em "dispositivos".` : '',
  ].filter(Boolean).join('\n');
}

// Tipo do tema para o molde: Informática sai da receita prática (que vale também para limpeza e primeiros socorros).
export const styleKind = (kind: 'lei' | 'pratica' | 'lingua' | 'calculo', subject: string, title: string): StyleKind =>
  kind === 'pratica' && /\b(informatica|tecnologia da informacao|computacao|sistemas operacionais|banco de dados|redes de computadores|planilha|excel|word|windows)\b/.test(normalizeText(`${subject} ${title}`)) ? 'info' : kind;

// As passagens citadas entre aspas estão no trecho? Em Português com trecho, as alternativas são conferidas contra o
// enunciado (onde o trecho está), e a questão que cita passagem que não está nele sai.
export function quotesInText(q: { enunciado: string; alternativas: string[] }, texto: string) {
  const t = normalizeText(texto);
  // Cada par de aspas é consumido inteiro, também o curto ("contudo"): pedir tamanho mínimo na regex fazia ela recomeçar na
  // aspa de fechamento e capturar o que está entre duas citações. Citação curta (uma ou duas palavras) não é conferida.
  const quotes = [...[q.enunciado, ...q.alternativas].join('\n').matchAll(/[“"]([^”"]*)[”"]/g)]
    .map((m) => normalizeText(m[1]!.replace(/…|\.\.\./g, ' '))).filter((s) => s.split(' ').length >= 3);
  // Trecho com reticências ("… pode ser admirável, mas …") vale se cada palavra dele estiver no texto.
  return quotes.every((s) => t.includes(s) || s.split(' ').filter((w) => w.length > 3).every((w) => t.includes(w)));
}

// Quantas do lote combinam dispositivos: duas em lote de 4 ou mais, uma em lote menor; nenhuma com menos de dois trechos
// de lei (tema de um artigo só) ou fora de tema de lei.
export const combineTarget = (n: number, sources: number, isLaw: boolean) => (!isLaw || sources < 2 ? 0 : n >= 4 ? 2 : 1);

// Dispositivos distintos que a questão diz usar (o rótulo da fonte, "CPC, art. 238"), para medir a combinação.
export const distinctRefs = (refs: string[] | undefined) => new Set((refs ?? []).map((r) => normalizeText(r)).filter(Boolean)).size;
