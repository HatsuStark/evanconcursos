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

// Bloco do prompt com o molde da banca e a exigência de combinar dispositivos. `combine`: quantas questões do lote juntam
// dois dispositivos (0 quando o tema não tem dois dispositivos para juntar).
export function styleBlock(style: BancaStyle, ce: boolean, combine: number) {
  const s = style === 'geral' ? null : STYLES[style];
  const how = s?.combina ?? 'caso concreto cuja resposta depende de dois dispositivos (a regra de um e a exceção, o prazo ou a consequência de outro), ou afirmativas tiradas de dispositivos diferentes.';
  return [
    s ? `Como a banca cobra (siga este molde):\n${ce && s.certo ? s.certo : s.multipla}` : '',
    combine ? `- Combinação de dispositivos: pelo menos ${combine} questões do lote exigem juntar dois dispositivos diferentes das fontes para chegar à resposta, na forma da banca: ${how} Nessas, liste os dois em "dispositivos".` : '',
  ].filter(Boolean).join('\n');
}

// Quantas do lote combinam dispositivos: duas em lote de 4 ou mais, uma em lote menor; nenhuma com menos de dois trechos
// de lei (tema de um artigo só) ou fora de tema de lei.
export const combineTarget = (n: number, sources: number, isLaw: boolean) => (!isLaw || sources < 2 ? 0 : n >= 4 ? 2 : 1);

// Dispositivos distintos que a questão diz usar (o rótulo da fonte, "CPC, art. 238"), para medir a combinação.
export const distinctRefs = (refs: string[] | undefined) => new Set((refs ?? []).map((r) => normalizeText(r)).filter(Boolean)).size;
