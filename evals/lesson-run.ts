// Avaliação real da aula falada da apostila, fora do app: apostilas (JSON de linhas {content} do banco) → plano → roteiro
// de cada parte → conferência. Grava o texto de cada parte e o resumo de tempo, custo e problemas, para ler (ou ouvir).
// Uso: npx tsx evals/lesson-run.ts <arquivo-das-apostilas.json> <pasta-de-saída> [índice da apostila=0] [chaves das partes, separadas por vírgula]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateJson } from '../shared/ai/gemini.ts';
import { checkLesson, lessonPlan, lessonPrompt } from '../shared/ai/lesson.ts';
import { lessonJsonSchema, LessonSchema } from '../shared/ai/lesson-schema.ts';

const root = new URL('..', import.meta.url);
const env = Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const [file, out, which = '0', keys] = process.argv.slice(2);
if (!file || !out) { console.error('Uso: npx tsx evals/lesson-run.ts <apostilas.json> <pasta> [índice] [chaves]'); process.exit(1); }
const model = env.LESSON_MODEL || env.GUIDE_MODEL || 'claude-haiku-5-5';
const apiKey = model.startsWith('claude-') ? env.ANTHROPIC_API_KEY! : env.GEMINI_API_KEY!;
const PRICE = model.startsWith('claude-haiku') ? { input: 0.1, output: 0.5 } : { input: 0.75, output: 3.75 };   // US$/M tokens (ai_model_prices)
mkdirSync(out, { recursive: true });

const rows = JSON.parse(readFileSync(file, 'utf8')) as { content: Parameters<typeof lessonPlan>[0] }[];
const g = rows[Number(which)]!.content;
const plan = lessonPlan(g);
if (!plan) { console.error('Apostila sem seções completas: a aula usa a leitura por regras.'); process.exit(1); }
const parts = keys ? plan.filter((p) => keys.split(',').includes(p.key)) : plan;
let cost = 0;
await Promise.all(parts.map(async (p) => {
  const started = Date.now();
  let attempt = 0, issues: string[] = [], text = '';
  for (; attempt < 2; attempt++) {
    const prompt = lessonPrompt(p, g.perfil_banca?.banca) + (issues.length ? `\n\nA versão anterior foi recusada na conferência: ${issues.join('; ')}. Corrija isso.` : '');
    const r = await generateJson({ apiKey, model, parts: [{ text: prompt }], schema: LessonSchema, jsonSchema: lessonJsonSchema, thinkingLevel: 'low', timeoutMs: 110_000 });
    cost += (r.usage.inputTokens * PRICE.input + (r.usage.outputTokens + r.usage.thinkingTokens) * PRICE.output) / 1e6;
    const c = checkLesson(r.data.texto, p);
    text = c.text; issues = c.issues;
    if (c.ok) break;
  }
  writeFileSync(join(out, `${p.key}.txt`), text);
  console.log(`${p.key} (${p.kind}): ${Math.round((Date.now() - started) / 1000)} s, ${attempt + 1} tentativa(s), ${(text.match(/\S+/g) ?? []).length} palavras${issues.length ? `, PROBLEMAS: ${issues.join('; ')}` : ''}`);
}));
console.log(`${g.titulo}: US$ ${cost.toFixed(4)} (${model})`);
