// Conferência pela IA das apostilas já gravadas (a mesma que a função study-guide faz em toda apostila nova desde
// 2026-12-05; shared/ai/guide-check.ts): parágrafos, casos, quadros, gatilhos, listas e questões, com o texto oficial dos
// artigos que a apostila usou (coluna sources). Só apostilas sem content.conferencia.
// Uso: node --experimental-strip-types scripts/check-guides.ts [--apply] [--limit=N]
// Sem --apply só lista o que mudaria; com --apply grava a apostila corrigida (com content.conferencia) e guarda o
// conteúdo anterior em evals/results/conferencia-backup-<data>.json.
// Vai pela Management API (HTTPS): funciona mesmo quando o pooler do Postgres não responde.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { costUsd, generateJson, type GeminiUsage } from '../shared/ai/gemini.ts';
import { applyCheck, CHECK_PROMPT_VERSION, checkItems, checkPrompt, GuideCheck, guideCheckJsonSchema } from '../shared/ai/guide-check.ts';
import type { Guide } from '../shared/ai/guide.ts';
import { evalAi } from '../evals/ai.ts';

const root = new URL('..', import.meta.url);
const env = Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const apply = process.argv.includes('--apply');
const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.slice(8)) || 10_000;
const PARALLEL = 4, LAW_CHARS = 60_000;

async function sql<T>(query: string): Promise<T[]> {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`https://api.supabase.com/v1/projects/${env.SUPABASE_PROJECT_REF}/database/query`, {
      method: 'POST', headers: { Authorization: `Bearer ${env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
    });
    if (r.ok) return await r.json() as T[];
    if (r.status === 429 && attempt < 5) { await new Promise((ok) => setTimeout(ok, 15_000)); continue; }
    throw new Error(`Management API ${r.status}: ${(await r.text()).slice(0, 300)}`);
  }
}

type Row = { cache_key: string; title: string; subject_name: string; content: Guide & { conferencia?: unknown }; law: { ref: string; text: string }[] | null };
// Texto oficial de cada fonte ("CPP, art. 38"): lei pelo nome curto ou pela chave, artigo pelo rótulo.
const rows = await sql<Row>(`select g.cache_key, g.title, g.subject_name, g.content,
    (select jsonb_agg(jsonb_build_object('ref', x.ref, 'text', x.text)) from (
      select distinct on (s.ref) s.ref, a.text from unnest(g.sources) s(ref)
      join public.legal_norms n on n.short_name = split_part(s.ref, ', art. ', 1) or n.law_key = split_part(s.ref, ', art. ', 1)
      join public.legal_articles a on a.norm_id = n.id and a.label = split_part(s.ref, ', art. ', 2)
      order by s.ref, n.owner_id nulls first) x) as law
  from public.study_guides g
  where coalesce(g.content->>'parcial', 'false') <> 'true' and g.content->'conferencia' is null
  order by g.created_at desc limit ${limit}`);
const { model, apiKey, price } = evalAi(env);
const usage: GeminiUsage = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 };
const backup: { cache_key: string; content: Row['content'] }[] = [];
const backupFile = new URL(`evals/results/conferencia-backup-${new Date().toISOString().slice(0, 10)}.json`, root);
let done = 0, fixedAll = 0, removedAll = 0, keptAll = 0, failed = 0, changed = 0;

async function one(g: Row) {
  const items = checkItems(g.content);
  if (!items.length) return;
  let law = g.law ?? [], size = 0;
  law = law.filter((l) => (size += l.text.length) <= LAW_CHARS);
  try {
    const r = await generateJson({ apiKey, model, schema: GuideCheck, jsonSchema: guideCheckJsonSchema(), temperature: 0, thinkingLevel: 'medium', timeoutMs: 120_000,
      parts: [{ text: checkPrompt({ subject: g.subject_name, title: g.title, law }, items) }] });
    usage.inputTokens += r.usage.inputTokens; usage.outputTokens += r.usage.outputTokens; usage.thinkingTokens += r.usage.thinkingTokens;
    const { guide, fixed, removed, kept } = applyCheck(g.content, r.data.problemas);
    fixedAll += fixed; removedAll += removed; keptAll += kept.length;
    for (const p of r.data.problemas) console.log(`- ${g.title.slice(0, 55)} [${p.id}] ${p.motivo}${p.trecho ? ` · "${p.trecho.slice(0, 90)}" → "${p.correcao.slice(0, 90)}"` : ''}`);
    if (!apply) return;
    const conferencia = { versao: CHECK_PROMPT_VERSION, em: new Date().toISOString(), corrigidos: fixed, removidos: removed, nao_corrigidos: kept };
    const json = JSON.stringify({ ...guide, conferencia });
    if (json.includes('$chk$')) { console.log(`! ${g.title}: conteúdo com o marcador, não gravado`); return; }
    if (fixed || removed) {
      backup.push({ cache_key: g.cache_key, content: g.content });
      mkdirSync(new URL('evals/results/', root), { recursive: true });
      writeFileSync(backupFile, JSON.stringify(backup));
      changed++;
    }
    // Só grava se a apostila não mudou desde a leitura (outra conferência ou geração no meio).
    await sql(`update public.study_guides set content = $chk$${json}$chk$::jsonb where cache_key = '${g.cache_key.replace(/'/g, "''")}' and content->'conferencia' is null`);
  } catch (e) {
    failed++;
    console.log(`! ${g.title}: ${(e as Error).message.slice(0, 200)}`);
  } finally {
    if (++done % 20 === 0) console.log(`  … ${done}/${rows.length} · US$ ${costUsd(usage, price).toFixed(2)}`);
  }
}

const queue = [...rows];
await Promise.all(Array.from({ length: PARALLEL }, async () => { for (let g; (g = queue.shift()); ) await one(g); }));
console.log(`\napostilas ${rows.length} · corrigidos ${fixedAll} · removidos ${removedAll} · parágrafos sem correção aplicável ${keptAll} · falhas ${failed}${apply ? ` · alteradas ${changed}` : ' (sem --apply: nada gravado)'} · US$ ${costUsd(usage, price).toFixed(2)}`);
