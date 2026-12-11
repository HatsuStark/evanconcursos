// Conferência da apostila pela IA, depois de escrita: cada parágrafo, caso, gatilho, item e questão vai numerado, com o
// texto oficial da lei que a apostila usou. Volta a lista de erros: conteúdo que contradiz a lei ou o próprio texto,
// conta errada, resposta que não é a correta, caso que depende de fato que o enunciado não dá. O trecho errado é
// trocado pela correção quando aparece exatamente no item; caso e questão com problema saem (corrigir só o enunciado
// deixaria a resposta e a explicação desencontradas); item de lista sem correção aplicável sai; parágrafo sem correção
// aplicável fica (tirar mudaria a posição dos casos) e conta como não corrigido.
// Motivo (2026-12-05): casos com a resposta trocada ("60 dias" com a explicação dizendo trinta) e com condição da lei
// omitida chegaram ao aluno; a auditoria das apostilas gravadas reprovou 9 de 328 casos.
import { z } from 'zod';
import { CASE_LABEL, type GuideCase } from './guide-cases.ts';
import { fichaEsquema, type Ficha, type Guide, type GuideSource } from './guide.ts';

export const CHECK_PROMPT_VERSION = 'guide-check-v1';

export const GuideCheck = z.object({
  problemas: z.array(z.object({
    id: z.string().describe('Id do item, exatamente como entre colchetes (ex.: "s2.p3", "s1.c2", "gat4").'),
    analise: z.string().describe('Raciocínio curto: o que a lei ou o texto diz e o que o item afirma.'),
    motivo: z.string().describe('Uma frase para o professor.'),
    trecho: z.string().describe('O pedaço errado, copiado exatamente do item, o menor possível (uma frase ou parte dela). Vazio em caso ou questão.'),
    correcao: z.string().describe('O mesmo pedaço corrigido, no mesmo tom, para substituir o trecho. Vazio se não há correção segura.'),
  })).describe('Só itens com erro. Vazio se tudo confere.'),
});
export type GuideCheck = z.infer<typeof GuideCheck>;
export const guideCheckJsonSchema = () => z.toJSONSchema(GuideCheck, { target: 'draft-7' });

type Content = Partial<Guide> & { secoes?: (Guide['secoes'][number] & { casos?: GuideCase[] })[]; ficha?: Ficha };
// Ficha da revisão (review-v4): cada pedaço com id próprio. Itens de bloco saem quando não dá para corrigir; os outros
// campos ficam vazios (a tela esconde o que está vazio).
type FichaSlot = { id: string; get: (f: Ficha) => string; set: (f: Ficha, v: string) => void };
function fichaSlots(f: Ficha): FichaSlot[] {
  const slot = (id: string, get: FichaSlot['get'], set: FichaSlot['set']) => ({ id, get, set });
  return [
    slot('fc.conceito', (x) => x.conceito_chave, (x, v) => { x.conceito_chave = v; }),
    ...f.blocos.flatMap((b, i) => b.itens.map((_, j) => slot(`fc.b${i + 1}.i${j + 1}`, (x) => x.blocos[i]!.itens[j]!, (x, v) => { x.blocos[i]!.itens[j] = v; }))),
    slot('fc.sintese', (x) => x.sintese, (x, v) => { x.sintese = v; }),
    slot('fc.dist', (x) => x.distincao.explicacao, (x, v) => { x.distincao.explicacao = v; }),
    slot('fc.ex', (x) => x.exemplo.solucao, (x, v) => { x.exemplo.solucao = v; }),
    slot('fc.peg', (x) => x.pegadinha.explicacao, (x, v) => { x.pegadinha.explicacao = v; }),
    ...f.passo_mental.map((_, i) => slot(`fc.passo${i + 1}`, (x) => x.passo_mental[i]!, (x, v) => { x.passo_mental[i] = v; })),
    ...f.para_fixar.map((_, i) => slot(`fc.fix${i + 1}`, (x) => x.para_fixar[i]!, (x, v) => { x.para_fixar[i] = v; })),
  ];
}
// Texto mostrado ao revisor: no exemplo, na distinção e na pegadinha vai o par inteiro (a correção mira a 2ª parte).
const fichaLine = (f: Ficha, id: string, own: string) => (id === 'fc.dist' ? `${f.distincao.termos}: ${own}` : id === 'fc.ex' ? `${f.exemplo.situacao} → ${own}`
  : id === 'fc.peg' ? `Afirmação errada: ${f.pegadinha.frase} Por quê: ${own}` : own);
const paragraphs = (t: string) => t.split(/\n\s*\n|\n/).filter((x) => x.trim());
const caseLine = (c: GuideCase) => `${CASE_LABEL[c.tipo]}: ${c.enunciado} Opções: ${c.opcoes.map((o, i) => `${i + 1}) ${o}`).join(' | ')}. Marcada como correta: ${c.opcoes[c.correta]}. Explicação: ${c.explicacao}`;

// Itens numerados, na ordem da apostila. Ids: s<seção>.p<parágrafo>, s<seção>.c<caso>, s<seção>.e<exemplo>,
// s<seção>.b (como a banca cobra), intro, fc.* (ficha da revisão), obj<n>, quadro<n>.l<linha>, lei<n>, mem<n>, mne<n>, gat<n>, pb<n>, peg<n>,
// res<n>, q<n>, perg<n>. Números a partir de 1.
export function checkItems(g: Content): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  const add = (id: string, text: string | undefined) => { if (text?.trim()) out.push({ id, text: text.trim() }); };
  add('intro', g.introducao);
  if (g.ficha) {
    const f = g.ficha;
    for (const s of fichaSlots(f)) add(s.id, fichaLine(f, s.id, s.get(f)));
    add('fc.como', `${f.como_cai.afirmacao} Gabarito marcado: ${f.como_cai.gabarito}. Explicação: ${f.como_cai.explicacao}`);
  }
  (g.objetivos ?? []).forEach((x, i) => add(`obj${i + 1}`, x));
  (g.secoes ?? []).forEach((s, i) => {
    paragraphs(s.texto ?? '').forEach((p, j) => add(`s${i + 1}.p${j + 1}`, p));
    (s.casos ?? []).forEach((c, k) => add(`s${i + 1}.c${k + 1}`, caseLine(c)));
    (s.exemplos ?? []).forEach((e, k) => add(`s${i + 1}.e${k + 1}`, e));
    add(`s${i + 1}.b`, s.como_banca_cobra);
  });
  (g.quadros ?? []).forEach((q, i) => q.linhas.forEach((l, j) => add(`quadro${i + 1}.l${j + 1}`, `${q.titulo} — ${q.colunas.map((c, k) => `${c}: ${l[k] ?? ''}`).join('; ')}`)));
  (g.legislacao ?? []).forEach((l, i) => add(`lei${i + 1}`, `${l.ref}: ${l.comentario}`));
  (g.memorizar ?? []).forEach((x, i) => add(`mem${i + 1}`, x));
  (g.mnemonicos ?? []).forEach((m, i) => add(`mne${i + 1}`, `${m.alvo} — ${m.mnemonico} — ${m.explicacao}`));
  (g.gatilhos ?? []).forEach((x, i) => add(`gat${i + 1}`, `${x.pista} → ${x.resposta}`));
  (g.pontos_banca ?? []).forEach((x, i) => add(`pb${i + 1}`, x));
  (g.pegadinhas ?? []).forEach((x, i) => add(`peg${i + 1}`, x));
  (g.resumo ?? []).forEach((x, i) => add(`res${i + 1}`, x));
  (g.questoes ?? []).forEach((q, i) => add(`q${i + 1}`, `${q.enunciado} ${q.alternativas.map((a, k) => `${String.fromCharCode(65 + k)}) ${a}`).join(' ')} Gabarito: ${q.gabarito}. Comentário: ${q.comentario}`));
  (g.perguntas ?? []).forEach((x, i) => add(`perg${i + 1}`, `${x.pergunta} → ${x.resposta}`));
  return out;
}

export function checkPrompt(p: { subject: string; title: string; law: GuideSource[] }, items: { id: string; text: string }[]) {
  const law = p.law.map((l) => `[${l.ref}] ${l.text}`).join('\n\n');
  return `Você é professor revisor de material para concursos públicos. Confira a apostila de ${p.subject}, tema "${p.title}", item por item, como quem vai assinar o material.
${law ? `Texto oficial e atual da lei usado na apostila (vale mais que a sua memória: a lei pode ter mudado depois do que você conhece):\n${law}\n` : ''}
Aponte só erros de conteúdo:
- afirmação que contradiz o texto da lei acima (prazo, número, sujeito, condição, exceção trocada);
- afirmação sobre lei fora dos trechos acima que você tem certeza de que está errada (na dúvida, não aponte: a lei pode ser nova);
- conta ou raciocínio errado; contradição entre itens da apostila;
- caso (s?.c?) ou questão (q?): resolva você mesmo antes de olhar a marcada; aponte se a correta é outra, se a explicação contradiz a marcada, se mais de uma opção serve, ou se a resposta depende de fato que o enunciado não dá (ex.: a lei exige imóvel "que assegure o pagamento" e o enunciado só diz que a pessoa tem um imóvel).
Não aponte estilo, simplificação didática correta, omissão de detalhe nem preferência de redação.
Em parágrafo e item de texto, "trecho" é o pedaço errado copiado exatamente e "correcao" é o mesmo pedaço certo, curto, no mesmo tom.

${items.map((i) => `[${i.id}] ${i.text}`).join('\n')}`;
}

// Aplica a conferência. Devolve a apostila corrigida e o que foi feito, para o registro.
export function applyCheck<T extends Content>(g: T, problems: GuideCheck['problemas']): { guide: T; fixed: number; removed: number; kept: string[] } {
  const c = structuredClone(g);
  let fixed = 0, removed = 0;
  const kept: string[] = [];
  const swap = (text: string, trecho: string, correcao: string) => {
    const t = trecho.trim(), r = correcao.replace(/\s*\n\s*/g, ' ').trim();
    if (!t || !r || t === r) return null;
    const at = text.indexOf(t);
    if (at < 0 || text.indexOf(t, at + 1) >= 0) return null;
    return text.slice(0, at) + r + text.slice(at + t.length);
  };
  const drop = new Map<string, Set<number>>();
  const dropAt = (list: string, n: number) => { const set = drop.get(list) ?? drop.set(list, new Set()).get(list)!; if (!set.has(n)) { set.add(n); removed++; } };
  // Tenta trocar o trecho em um dos campos do objeto; devolve se trocou.
  const fixIn = <O extends Record<string, unknown>>(o: O | undefined, fields: (keyof O)[], p: GuideCheck['problemas'][number]) => {
    if (!o) return false;
    for (const f of fields) {
      const v = o[f];
      if (typeof v !== 'string') continue;
      const s = swap(v, p.trecho, p.correcao);
      if (s !== null) { (o as Record<string, unknown>)[f as string] = s; fixed++; return true; }
    }
    return false;
  };
  for (const p of problems) {
    const id = p.id.trim().toLowerCase();
    let m: RegExpMatchArray | null;
    if ((m = id.match(/^s(\d+)\.p(\d+)$/))) {
      const s = c.secoes?.[Number(m[1]) - 1];
      if (!s) continue;
      const parts = s.texto.split(/(\n\s*\n|\n)/);
      let n = 0, done = false;
      for (let k = 0; k < parts.length && !done; k++) {
        if (/^\n/.test(parts[k]!) || !parts[k]!.trim()) continue;
        if (++n !== Number(m[2])) continue;
        const r = swap(parts[k]!, p.trecho, p.correcao);
        if (r !== null) { parts[k] = r; s.texto = parts.join(''); fixed++; }
        else kept.push(`${p.id}: ${p.motivo}`);
        done = true;
      }
    } else if ((m = id.match(/^s(\d+)\.c(\d+)$/))) dropAt(`casos${Number(m[1]) - 1}`, Number(m[2]) - 1);
    else if ((m = id.match(/^s(\d+)\.e(\d+)$/))) {
      const s = c.secoes?.[Number(m[1]) - 1], k = Number(m[2]) - 1;
      const v = s?.exemplos?.[k];
      if (v === undefined) continue;
      const r = swap(v, p.trecho, p.correcao);
      if (r !== null) { s!.exemplos[k] = r; fixed++; } else dropAt(`exemplos${Number(m[1]) - 1}`, k);
    } else if ((m = id.match(/^s(\d+)\.b$/))) {
      const s = c.secoes?.[Number(m[1]) - 1];
      if (s && !fixIn(s as unknown as Record<string, unknown>, ['como_banca_cobra'], p)) { s.como_banca_cobra = ''; removed++; }
    } else if (id === 'intro') {
      if (!fixIn(c as unknown as Record<string, unknown>, ['introducao'], p)) kept.push(`${p.id}: ${p.motivo}`);
    } else if ((m = id.match(/^quadro(\d+)\.l(\d+)$/))) {
      const q = c.quadros?.[Number(m[1]) - 1], k = Number(m[2]) - 1, row = q?.linhas[k];
      if (!row) continue;
      const cell = row.findIndex((x) => swap(x, p.trecho, p.correcao) !== null);
      if (cell >= 0) { row[cell] = swap(row[cell]!, p.trecho, p.correcao)!; fixed++; } else dropAt(`quadro${Number(m[1]) - 1}`, k);
    } else if ((m = id.match(/^(obj|mem|pb|peg|res)(\d+)$/))) {
      const field = { obj: 'objetivos', mem: 'memorizar', pb: 'pontos_banca', peg: 'pegadinhas', res: 'resumo' }[m[1] as 'obj'] as 'objetivos';
      const list = c[field] as string[] | undefined, k = Number(m[2]) - 1;
      if (list?.[k] === undefined) continue;
      const r = swap(list[k]!, p.trecho, p.correcao);
      if (r !== null) { list[k] = r; fixed++; } else dropAt(field, k);
    } else if ((m = id.match(/^(lei|mne|gat|perg)(\d+)$/))) {
      const spec = { lei: ['legislacao', ['comentario']], mne: ['mnemonicos', ['mnemonico', 'explicacao', 'alvo']], gat: ['gatilhos', ['resposta', 'pista']], perg: ['perguntas', ['resposta', 'pergunta']] } as const;
      const [field, fields] = spec[m[1] as 'lei'];
      const list = c[field] as unknown as Record<string, unknown>[] | undefined, k = Number(m[2]) - 1;
      if (!list?.[k]) continue;
      if (!fixIn(list[k], fields as unknown as string[], p)) dropAt(field, k);
    } else if ((m = id.match(/^q(\d+)$/))) dropAt('questoes', Number(m[1]) - 1);
    else if (id === 'fc.como' && c.ficha) { c.ficha.como_cai = { afirmacao: '', explicacao: '', gabarito: 'Certo' }; removed++; }
    else if (id.startsWith('fc.') && c.ficha) {
      const s = fichaSlots(c.ficha).find((x) => x.id === id);
      if (!s) continue;
      const r = swap(s.get(c.ficha), p.trecho, p.correcao);
      if (r !== null) { s.set(c.ficha, r); fixed++; }
      else if ((m = id.match(/^fc\.b(\d+)\.i(\d+)$/))) dropAt(`ficha${Number(m[1]) - 1}`, Number(m[2]) - 1);
      else { s.set(c.ficha, ''); removed++; }
    }
  }
  const keep = <X,>(list: X[] | undefined, key: string) => (list && drop.has(key) ? list.filter((_, i) => !drop.get(key)!.has(i)) : list);
  c.secoes = c.secoes?.map((s, i) => ({ ...s, casos: keep(s.casos, `casos${i}`), exemplos: keep(s.exemplos, `exemplos${i}`) ?? s.exemplos })) as T['secoes'];
  c.quadros = c.quadros?.map((q, i) => ({ ...q, linhas: keep(q.linhas, `quadro${i}`)! }));
  if (c.ficha) {
    const f = c.ficha;
    f.blocos = f.blocos.map((b, i) => ({ ...b, itens: keep(b.itens, `ficha${i}`)! }));
    f.passo_mental = f.passo_mental.filter(Boolean); f.para_fixar = f.para_fixar.filter(Boolean);
    c.esquema = fichaEsquema(f);
  }
  for (const f of ['objetivos', 'memorizar', 'pontos_banca', 'pegadinhas', 'resumo', 'legislacao', 'mnemonicos', 'gatilhos', 'perguntas', 'questoes'] as const) {
    if (c[f]) (c as Record<string, unknown>)[f] = keep(c[f] as unknown[], f);
  }
  return { guide: c, fixed, removed, kept };
}
