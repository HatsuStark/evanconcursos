// Banco próprio (projeto apiQuestoes): provas do PCI transcritas e classificadas na taxonomia da Quest API. Cada prova
// aceita é um JSON; aqui as questões viram linhas de `qbank_questions` no mesmo formato público das da Quest, então
// `fromCache` as serve antes de gastar créditos, e correção, explicação, mnemônico e caderno de erros funcionam iguais.
// Ficam de fora: anuladas, dependentes de imagem (o JSON só tem a descrição), suspeitas de desatualizadas, sem matéria
// classificada, sem gabarito válido e as de interpretação que citam um texto que não veio na transcrição.

export interface OwnExam {
  prova: { banca: string; orgao: string; cargo: string; ano: number; formato: string };
  classificacao?: { banca?: string; carreiras?: string[] };
  textos?: Record<string, string>;
  questoes: {
    numero: number; enunciado: string; alternativas: { letra: string; texto: string }[]; gabarito: string | null;
    anulada: boolean; texto_associado: string | null; depende_visual: boolean;
    classificacao?: { materia: string; assunto: string; dificuldade: number; desatualizada: boolean };
  }[];
}
export interface OwnRow {
  qid: string; materia: string; assunto: string; gabarito: string;
  payload: {
    qid: string; enunciado: string; tipo: string; dificuldade: number;
    alternativas: { letra: string; texto: string; imagens: string[] }[];
    textos: string[]; anexos: string[];
    prova: { banca: string; ano: number; orgao: string; cargo: string };
    materia: string; assunto: string; carreiras: string[]; fonte: 'propria';
  };
}

import { dropBrokenMarks, hasMark, missingMark } from '../ai/marks.ts';

export const OWN_PREFIX = 'own-';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Texto da transcrição (parágrafos por linha em branco, destaques em ***negrito e itálico***, **negrito** e *itálico*) para o
// HTML que a tela já exibe. O triplo vem antes: o duplo sozinho deixava "<strong>*texto</strong>*" e a questão que pergunta
// pela formatação perdia o itálico. O simples só vale colado ao texto ("2 * 3" fica).
export function ownHtml(text: string) {
  const inline = (s: string) => escape(s)
    .replace(/\*\*\*([^*\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(.+?)\*\*/gs, '<strong>$1</strong>')
    .replace(/(?<![*\w])\*(?=[^\s*])([^*\n]+?)(?<=[^\s*])\*(?![*\w])/g, '<em>$1</em>')
    .replace(/\n/g, '<br>');
  return text.trim().split(/\n\s*\n/).map((p) => `<p>${inline(p.trim())}</p>`).join('');
}

// Id estável por prova e número (sem ":" para passar no filtro de id das questões livres). `hash` dá os 16 primeiros hex
// de um SHA-1; vem de fora para o arquivo rodar no Node e no Deno.
export const ownQid = (hash: (s: string) => string, examKey: string, numero: number) => `${OWN_PREFIX}${hash(`${examKey}#${numero}`).slice(0, 16)}`;

// Questão de Português que fala de "o texto", da personagem, do narrador, do autor, de um parágrafo ou da tirinha, sem texto-base
// associado e sem trazer o trecho no próprio enunciado: sem o texto não dá para responder (comum nas provas soltas,
// montadas à mão). Fica só em Português e afins, onde "o texto" quase sempre é o texto-base; em Direito e Informática
// ("texto constitucional", "editor de texto") a regra pegaria questões boas.
// Espaços como \s+: nas da Quest o enunciado vem com as quebras de linha do PDF ("conteúdo do\ntexto").
const READING = /portuguesa|interpreta|literatura|reda[cç][aã]o/i;
const CITES_TEXT = new RegExp([
  String.raw`\b(d|n|pel|a)?o\s+texto\b(?![- \n](oficial|jornalístico|constitucional|legal|normativo|expresso|atual|base|dissertativo|narrativo|descritivo|argumentativo|literário|técnico|científico|da|de|do|a seguir|abaixo|seguinte))`,
  String.raw`\btextos?\s+(I|II|III|1|2|3)\b`, String.raw`\bpersonage(m|ns)\b`, String.raw`\bnarrador`, String.raw`\beu\s+lírico`,
  String.raw`\bparágrafos?\s+(final|inicial|anterior|seguinte|introdutório|conclusivo)`,
  String.raw`\b(primeiro|segundo|terceiro|quarto|quinto|sexto|último|penúltimo|\d+\s*[ºo°])\s+parágrafo`,
  String.raw`\blinhas?\s+\d`, String.raw`\bautora?\b`, String.raw`\bcronista\b`, String.raw`\bpoeta\b`,
  // Tirinha, charge e afins: sem a imagem nem a transcrição, não há o que ler.
  String.raw`\b(d|n|pel)?[ae]ss?[ae]s?\s+tiras?\b`, String.raw`\b(d|n|pel)?as?\s+tiras?\b`, String.raw`\btirinhas?\b`, String.raw`\bcharges?\b`, String.raw`\bcartuns?\b`, String.raw`\bquadrinhos?\b`,
  String.raw`\b(primeiro|segundo|terceiro|quarto|último|penúltimo|\d+\s*[ºo°])\s+quadr(o|inho)`,
  // "Na fala do segundo mosquito", "a fala da mulher": a fala vem da tira ou do texto que não veio.
  String.raw`\bfalas?\s+d[oa]s?\s+(?!texto\b)[a-zà-ú]+`,
  String.raw`\b(d|n|pel)?[oa]s?\s+(poema|crônica|anúncio|propaganda|cartaz|infográfico|editorial|reportagem|notícia|entrevista|pesquisa|gráfico|fábula)\b`,
  String.raw`\b(dados|informações|resultados)\s+(apresentad|divulgad|mostrad)`,
].join('|'), 'i');
// Trecho citado, texto colado depois do comando, ou "leia/a seguir/abaixo" (o texto vem no enunciado); redação oficial.
const INLINE = /[“"«]|\n.{100,}|a seguir|abaixo|seguinte|leia|oficia/i;
// Mesmo com trecho citado, precisam do texto inteiro: o referente de um termo ("“isso” refere-se", "retoma") e o texto
// pelo código do Cebraspe ("texto CB1A1AAA"). Linha citada com o período entre aspas responde sozinha.
const WHOLE = /\b(refere-se|(?<!no que )se refere|retoma|faz referência|remete)\b/i;
const CODED = /\btexto\s+(?=[A-Z]*\d)[A-Z0-9]{5,}\b/;
export const citesMissingText = (enunciado: string, materia: string) =>
  READING.test(materia) && enunciado.length <= 350 && CITES_TEXT.test(enunciado)
  && (!INLINE.test(enunciado) || WHOLE.test(enunciado) || CODED.test(enunciado));

// HTML do payload (o das próprias e o da Quest) para o texto que citesMissingText espera.
const textOf = (html: string) => html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  .replace(/[ \t]+/g, ' ').trim();
// Questão já no formato público que cita um texto que não veio (sem texto associado nem anexo, que pode ser a tirinha).
// Vale para todas as fontes: a Quest às vezes manda `textos_associados` vazio.
export const lacksText = (p: { enunciado: string; textos?: string[]; anexos?: string[]; materia?: string; alternativas?: { texto: string; imagens?: string[] }[] }) =>
  lacksVisual(p) || (!(p.textos ?? []).some((t) => !onlyCredit(t)) && !p.anexos?.length
  && (citesMissingText(textOf(p.enunciado ?? ''), p.materia ?? '') || altsCiteText(p.alternativas ?? [], p.materia ?? '')));

// Questão que depende de imagem (charge, tira, "elementos não verbais", "a figura abaixo") e a imagem não veio: sem anexo,
// sem <img> e sem transcrição dela. Com texto-base presente também: "a charge e o texto" com só a notícia, ou "leia a tira"
// com o texto de outra questão. A transcrição da IA descreve a imagem entre colchetes ("[Tirinha… Quadro 1]") ou fala dela
// ("Tirinha da Mafalda: Susanita…"); o crédito entre parênteses ("(Tiras de Armandinho)") não conta.
// Tira e charge com artigo ou demonstrativo: "ele tira" (verbo) e "B- Charge" (gênero numa lista) não são a imagem; nem
// "história em quadrinhos" (gênero). "Não verbal" só no comando que manda considerar os elementos não verbais: "comunicação
// não verbal" e "signos verbais e não verbais nesse tipo de texto" falam do assunto, não de uma imagem.
const VISUAL_READING = new RegExp([
  String.raw`(?:^|[\s(])(?:a|à|na|da|pela|nessa|dessa|nesta|desta|essa|esta|última|primeira|segunda)\s+(?:tiras?|tirinhas?|charges?|cartum)\b`,
  String.raw`\btirinhas?\b`, String.raw`(?<!\bem\s)\bquadrinhos?\b`, String.raw`\bquadro\s+da\s+tira\b`,
  String.raw`\b(consideran\w*|com base n\w*|a partir d\w*|observando|analisando)(-se)?\s+(n?[oa]s?\s+)?(elementos|linguage(m|ns)|recursos|aspectos)\b[^.?]{0,30}n[ãa]o[- ]verba`,
].join('|'), 'i');
// Fala da tira citada inteira no enunciado (entre aspas, depois de travessão ou marcador): dá para responder sem a imagem.
// Palavra solta entre aspas ("os termos “metamorfose” e “decepção”") não basta.
const QUOTED = /[“"«][^”"»]{25,}[”"»]|(?:^|\s)[–•-]\s[^–•\n]{25,}/;
const VISUAL_ANY = new RegExp([
  // "obra acima citada" é o livro; "fotografia apresentada" e "imagem apresentada nos monitores" não apontam figura.
  String.raw`\b(imagem|figura|fotografia|foto|ilustração|gravura|pintura|obra|mapa)\s+(abaixo|acima|a seguir|seguinte)(?!\s+(citad|mencionad|referid))`,
  String.raw`\b(observe|considere|analise|veja)\s+(a|o)\s+(imagem|figura|fotografia|foto|ilustração|gravura|pintura|obra|mapa)\b(?!\s+de\s+linguagem)`,
  String.raw`\b(conforme|segundo|de acordo com|com base n)\s*(a|o)\s+(imagem|figura|ilustração)\b(?!\s+de\s+linguagem)`,
  String.raw`\btexto\s+e\s+(a|n?a)\s+(imagem|figura|foto|fotografia|ilustração)\b`,
].join('|'), 'i');
const DESCRIBES = /\[|\b(tirinha|tiras?|charges?|cartuns?|quadros?|quadrinhos?|imagem|ilustra|figura|bal[ãa]o|desenho|foto|cena|personage(m|ns))\b/i;
export const lacksVisual = (p: { enunciado: string; textos?: string[]; anexos?: string[]; materia?: string; alternativas?: { texto: string; imagens?: string[] }[] }) => {
  if (p.anexos?.length || (p.alternativas ?? []).some((a) => a.imagens?.length)) return false;
  const all = [p.enunciado ?? '', ...(p.textos ?? []), ...(p.alternativas ?? []).map((a) => a.texto ?? '')];
  if (all.some((h) => /<img\b/i.test(h))) return false;
  const e = textOf(p.enunciado ?? '');
  const reading = READING.test(p.materia ?? '') && VISUAL_READING.test(e) && !(QUOTED.test(e) && !WHOLE.test(e));
  if (!reading && !VISUAL_ANY.test(e)) return false;
  // Descrição no enunciado (colchetes), figura transcrita como tabela ou bloco de código (planilha, saída de comando), ou
  // num texto-base, fora dos parênteses do crédito.
  if (/\[|\|\s*:?-{3}|```|(\|[^|\n]*){4}/.test(p.enunciado ?? '')) return false;
  return !(p.textos ?? []).some((t) => DESCRIBES.test(textOf(t).replace(/\([^)]*\)/g, ' ')));
};

// Alternativas que localizam trechos no texto ("... (6º parágrafo)", "(l. 12)"): o enunciado pode nem falar do texto.
const LOCATES = /\(\s*(\d+\s*[ºo°]|primeiro|segundo|terceiro|quarto|quinto|último|penúltimo)\s+parágrafo\s*\)|\(\s*(l|ls|linhas?)\.?\s*\d/i;
export const altsCiteText = (alts: { texto: string }[], materia: string) => READING.test(materia) && alts.some((a) => LOCATES.test(textOf(a.texto ?? '')));

// Texto associado que é só a fonte ("(Quino. Disponível em: www…)"): a tirinha ou o gráfico era imagem e se perdeu na
// transcrição. Sem os parênteses e os endereços, sobra pouco ou nada.
export const onlyCredit = (html: string) =>
  textOf(html).replace(/\([^)]*\)/g, ' ').replace(/(https?:\/\/|www\.)\S+/gi, ' ').replace(/\bDispon[íi]vel em:?/gi, ' ').replace(/[\s.,;:–-]+/g, ' ').trim().length < 25;

// Comando fala em termo destacado/sublinhado e nada vem marcado (nem no enunciado, nem no texto, sem anexo), ou a marca está
// só em parte das alternativas ("cuja palavra em destaque…" com negrito numa só): a transcrição do PCI perde o negrito e a
// Quest às vezes também; sem saber qual é o termo, não dá para responder.
// Também quando o comando é genérico e cada alternativa cita o trecho e fala da "palavra destacada" nele: alternativa assim
// sem marca perdeu o negrito na transcrição (ex.: "Em “o desenho da sociedade…”, a palavra destacada…").
const ALT_REFERS = /\b(palavras?|express(ão|ões)|termos?|vocábulos?|trechos?|verbos?|formas? verba(l|is)|pronomes?|conjunç(ão|ões)|locuç(ão|ões))\s+(destacad|sublinhad|grifad|em destaque|em negrito)/i;
// Também quando as alternativas vêm iguais: a diferença entre elas era formatação (itálico, negrito) ou fórmula que a
// transcrição perdeu ("Brasil" cinco vezes, "( );" em quatro). Todas iguais, três ou mais iguais, ou repetida sem letra nem
// número. Duas iguais com texto (erro de digitação da prova, "I, II e IV" duas vezes) ainda dá para responder; quando a
// repetida é o gabarito, ownRows tira.
const altKey = (html: string) => html.replace(/\s+/g, ' ').trim();
export const lostAlts = (alts: { texto: string }[]) => {
  const count = new Map<string, number>();
  for (const a of alts) { const k = altKey(a.texto ?? ''); count.set(k, (count.get(k) ?? 0) + 1); }
  if (alts.length >= 2 && count.size === 1) return true;
  return [...count].some(([k, n]) => n >= 3 || (n >= 2 && !/[\p{L}\p{N}]/u.test(textOf(k))));
};
export const lacksMark = (p: { enunciado: string; alternativas?: { texto: string }[]; textos?: string[]; anexos?: string[] }) => {
  const alts = p.alternativas ?? [];
  if (lostAlts(alts)) return true;
  if (p.anexos?.length || (p.textos ?? []).some(hasMark)) return false;
  if (missingMark(p.enunciado ?? '')) return !alts.length || !alts.every((a) => hasMark(a.texto ?? ''));
  // Enunciado que fala de aspas ou de "destacar" já diz qual é o trecho destacado (o que está entre aspas).
  if (/\baspas\b|\bdestac(ar|a|am|ou)\b/i.test(p.enunciado ?? '')) return false;
  return alts.some((a) => ALT_REFERS.test(a.texto ?? '') && !hasMark(a.texto ?? ''));
};

// Texto-base que vazou para questões que não são dele. O transcritor sem IA (textos "ST…") deixa o texto sem faixa
// reconhecida valendo até o próximo texto, e o último da prova ia até a questão final: o texto de Espanhol das questões
// 9 e 10 aparecia em Direito, Informática e Estatística. Sai quando (1) o texto declara a faixa ("para responder às
// questões 09 e 10", "preguntas", "questions") e a questão está fora; ou (2) a questão é de outra matéria que a dona do
// texto (leitura, se alguma questão de língua o usa; senão a matéria da primeira) e o enunciado não fala de texto.
const LANGUAGE = /l[íi]ngua|portuguesa|interpreta|literatura|reda[cç][aã]o|ingl[eê]s|espanhol|estrangeira/i;
const RANGE = /\b(?:quest|pregunta|question|ite)\S{0,4}\s*(?:de\s+|from\s+)?(\d{1,3})\s*(?:a|e|y|and|to|até|à|-|–)\s*(\d{1,3})\b/i;
const MENTIONS_TEXT = /\btextos?\b(?!\s+(constitucional|legal|normativo|da\s+(lei|constituição|norma)|do\s+(código|estatuto|decreto|regimento)))|\btrechos?\b|\bfragmentos?\b|\btext\b|\bpassage\b|\bexcerpt\b|\bseg[uú]n el\b|\baccording to the\b/i;
export function textOwners(exam: OwnExam) {
  const owner = new Map<string, string>();
  for (const q of [...exam.questoes].sort((a, b) => a.numero - b.numero)) {
    const m = q.classificacao?.materia;
    if (!m || q.anulada) continue;
    for (const k of (q.texto_associado ?? '').split(/[,;\s]+/).filter(Boolean)) {
      if (LANGUAGE.test(m)) owner.set(k, 'leitura');
      else if (!owner.has(k)) owner.set(k, m);
    }
  }
  return owner;
}
export const textFits = (text: string, owner: string | undefined, q: { numero: number; enunciado: string; materia: string }) => {
  const r = RANGE.exec(text.slice(0, 300).replace(/\*/g, ''));
  if (r) {
    const de = Number(r[1]), ate = Number(r[2]);
    if (de <= ate && ate - de < 30 && (q.numero < de || q.numero > ate)) return false;
  }
  const group = LANGUAGE.test(q.materia) ? 'leitura' : q.materia;
  return !owner || owner === group || MENTIONS_TEXT.test(q.enunciado);
};

// `dropped`: ids das descartadas por falta de texto ou de destaque, para o importador tirar do banco as que entraram antes da regra.
export function ownRows(exam: OwnExam, qidOf: (numero: number) => string): { rows: OwnRow[]; skipped: Record<string, number>; dropped: string[] } {
  const skipped: Record<string, number> = {};
  const dropped: string[] = [];
  const skip = (why: string) => { skipped[why] = (skipped[why] ?? 0) + 1; };
  const banca = exam.classificacao?.banca || exam.prova.banca;
  const rows: OwnRow[] = [];
  const owners = textOwners(exam);
  for (const q of exam.questoes) {
    const c = q.classificacao;
    const letras = q.alternativas.map((a) => a.letra.toUpperCase());
    const gabarito = (q.gabarito ?? '').trim().toUpperCase();
    const ce = !q.alternativas.length;
    if (q.anulada) { skip('anulada'); continue; }
    if (q.depende_visual) { skip('imagem'); continue; }
    if (!c?.materia) { skip('sem matéria'); continue; }
    if (c.desatualizada) { skip('desatualizada'); continue; }
    if (ce ? !['C', 'E'].includes(gabarito) : !letras.includes(gabarito)) { skip('gabarito'); continue; }
    const qid = qidOf(q.numero);
    const textos = (q.texto_associado ?? '').split(/[,;\s]+/).filter(Boolean)
      .filter((k) => exam.textos?.[k] && textFits(exam.textos[k], owners.get(k), { numero: q.numero, enunciado: q.enunciado, materia: c.materia }))
      .map((k) => ownHtml(exam.textos![k]));
    if (!textos.some((t) => !onlyCredit(t)) && citesMissingText(q.enunciado, c.materia)) { skip('sem texto'); dropped.push(qid); continue; }
    const row: OwnRow = {
      qid, materia: c.materia, assunto: c.assunto ?? '', gabarito,
      payload: {
        qid, enunciado: ownHtml(dropBrokenMarks(q.enunciado)), tipo: ce ? 'certo e errado' : 'multipla escolha',
        dificuldade: Math.max(1, Math.min(5, Math.round(c.dificuldade || 3))),
        alternativas: q.alternativas.map((a) => ({ letra: a.letra.toUpperCase(), texto: ownHtml(a.texto), imagens: [] })),
        textos, anexos: [],
        prova: { banca, ano: exam.prova.ano, orgao: exam.prova.orgao, cargo: exam.prova.cargo },
        materia: c.materia, assunto: c.assunto ?? '', carreiras: exam.classificacao?.carreiras ?? [], fonte: 'propria',
      },
    };
    if (lacksText(row.payload)) { skip('sem texto'); dropped.push(qid); continue; }
    if (lacksMark(row.payload)) { skip('sem destaque'); dropped.push(qid); continue; }
    const alts = row.payload.alternativas, certa = alts.find((a) => a.letra === gabarito);
    if (certa && alts.some((a) => a !== certa && altKey(a.texto) === altKey(certa.texto))) { skip('gabarito repetido'); dropped.push(qid); continue; }
    rows.push(row);
  }
  return { rows, skipped, dropped };
}
