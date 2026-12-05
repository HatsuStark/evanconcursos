// Confere os casos das apostilas gravadas ("Na prática", "Parece, mas não é", "Questão") com a IA como juiz: resposta
// marcada errada, ambígua ou dependente de um fato que o enunciado não dá. Uma chamada por apostila.
// Uso: node --experimental-strip-types scripts/audit-cases.ts [--apply] [--since=2026-12-01]
// Sem --apply só lista; com --apply tira da apostila os casos reprovados (o resto da apostila fica igual) e guarda o
// conteúdo anterior em evals/results/casos-backup-<data>.json.
// Vai pela Management API (HTTPS): funciona mesmo quando o pooler do Postgres não responde.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { costUsd, generateJson, type GeminiUsage } from '../shared/ai/gemini.ts';
import { CASE_LABEL, contradictsAnswer, type GuideCase } from '../shared/ai/guide-cases.ts';
import { evalAi } from '../evals/ai.ts';

const root = new URL('..', import.meta.url);
const env = Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const apply = process.argv.includes('--apply');
const since = process.argv.find((a) => a.startsWith('--since='))?.slice(8) ?? '2000-01-01';
if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error('--since=AAAA-MM-DD');

async function sql<T>(query: string): Promise<T[]> {
  const r = await fetch(`https://api.supabase.com/v1/projects/${env.SUPABASE_PROJECT_REF}/database/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
  });
  if (!r.ok) throw new Error(`Management API ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return await r.json() as T[];
}

const Verdict = z.object({
  casos: z.array(z.object({
    n: z.number().int(),
    analise: z.string().describe('Raciocínio curto: o que a regra exige, o que o enunciado dá e qual opção decorre disso.'),
    veredito: z.enum(['certo', 'errado', 'ambiguo']).describe('certo: a resposta marcada é a única correta com os fatos dados. errado: a correta é outra opção, ou a explicação contradiz a marcada. ambiguo: depende de fato que o enunciado não dá, ou mais de uma opção serve.'),
    motivo: z.string().describe('Uma frase para o professor, vazia se certo.'),
  })),
});
const verdictSchema = z.toJSONSchema(Verdict, { target: 'draft-7' });

const prompt = (title: string, cases: { n: number; texto: string; c: GuideCase }[]) => `Você é professor revisor de material para concursos públicos (direito brasileiro e demais matérias). Confira cada caso da apostila "${title}".
Para cada caso: leia o trecho da apostila em que ele aparece, resolva o caso você mesmo pelo trecho, sem olhar a resposta marcada, e só então compare.
O trecho foi escrito a partir do texto oficial e atual da lei, que pode ter mudado depois do que você conhece (ex.: o CPP ganhou o art. 38, § 2º, com 12 meses de decadência na violência doméstica). Prazo, número ou parágrafo que o trecho afirma vale como lei: não reprove por divergir do que você lembra da lei. Reprove pelo que se confere sem saber a lei de cor: resposta que contradiz o trecho ou a explicação, conta errada, sujeito trocado, fato que falta no enunciado.
- errado: a opção correta é outra, ou a explicação dá número, prazo ou sujeito diferente da opção marcada.
- ambiguo: a regra tem condição (ex.: "bens imóveis que assegurem o pagamento", "desde que", "salvo se") e o enunciado não diz se ela está cumprida, ou mais de uma opção pode ser defendida.
- certo: a marcada é a única correta com os fatos dados. Não reprove por estilo.

${cases.map(({ n, texto, c }) => `### Caso ${n} (${CASE_LABEL[c.tipo]})
Trecho da apostila: ${texto.slice(0, 2500)}
Enunciado: ${c.enunciado}
Opções: ${c.opcoes.map((o, i) => `${i + 1}) ${o}`).join(' | ')}
Resposta marcada: ${c.opcoes[c.correta]}
Explicação: ${c.explicacao}`).join('\n\n')}`;

type Row = { cache_key: string; title: string; content: { secoes?: { titulo: string; texto: string; casos?: GuideCase[] }[] } };
const rows = await sql<Row>(`select cache_key, title, content from public.study_guides
  where created_at >= '${since}' and exists (select 1 from jsonb_array_elements(coalesce(content->'secoes', '[]')) s where jsonb_array_length(coalesce(s->'casos', '[]')) > 0)
  order by created_at`);
const { model, apiKey, price } = evalAi(env);
const usage: GeminiUsage = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 };
let total = 0, flagged = 0, changed = 0;
const backup: { cache_key: string; content: Row['content'] }[] = [];
for (const g of rows) {
  const list = (g.content.secoes ?? []).flatMap((s, si) => (s.casos ?? []).map((c, ci) => ({ si, ci, texto: s.texto, c })));
  const items = list.map((x, n) => ({ ...x, n: n + 1 }));
  total += items.length;
  let verdicts: z.infer<typeof Verdict>['casos'] = [];
  try {
    const r = await generateJson({ apiKey, model, schema: Verdict, jsonSchema: verdictSchema, temperature: 0, thinkingLevel: 'medium', parts: [{ text: prompt(g.title, items) }] });
    usage.inputTokens += r.usage.inputTokens; usage.outputTokens += r.usage.outputTokens; usage.thinkingTokens += r.usage.thinkingTokens;
    verdicts = r.data.casos;
  } catch (e) { console.log(`! ${g.title}: ${(e as Error).message.slice(0, 200)}`); continue; }
  const bad = new Set<number>();
  for (const it of items) {
    const v = verdicts.find((x) => x.n === it.n);
    const rule = contradictsAnswer(it.c);
    if (!rule && (!v || v.veredito === 'certo')) continue;
    bad.add(it.n);
    console.log(`- [${v?.veredito ?? 'número'}] ${g.title.slice(0, 60)} · ${it.c.enunciado.slice(0, 120)} → marcada "${it.c.opcoes[it.c.correta]}" · ${v?.motivo || 'explicação dá número de outra opção'}`);
  }
  flagged += bad.size;
  if (apply && bad.size) {
    const secoes = (g.content.secoes ?? []).map((s, si) => ({ ...s, casos: (s.casos ?? []).filter((_, ci) => !bad.has(items.find((x) => x.si === si && x.ci === ci)!.n)) }));
    const json = JSON.stringify({ ...g.content, secoes });
    if (json.includes('$aud$')) { console.log(`! ${g.title}: conteúdo com o marcador, não gravado`); continue; }
    backup.push({ cache_key: g.cache_key, content: g.content });
    mkdirSync(new URL('evals/results/', root), { recursive: true });
    writeFileSync(new URL(`evals/results/casos-backup-${new Date().toISOString().slice(0, 10)}.json`, root), JSON.stringify(backup));
    await sql(`update public.study_guides set content = $aud$${json}$aud$::jsonb where cache_key = '${g.cache_key.replace(/'/g, "''")}'`);
    changed++;
  }
}
console.log(`\napostilas ${rows.length} · casos ${total} · reprovados ${flagged}${apply ? ` · apostilas alteradas ${changed}` : ' (sem --apply: nada gravado)'} · US$ ${costUsd(usage, price).toFixed(4)}`);
