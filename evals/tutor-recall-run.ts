// "Relembrar o conceito" da Aula guiada (tutor-v7): perguntas de construção e reforço de uma aula real, com o resumo da
// regra de cada uma e o que o revisor achou dele (relembrar_ruim = resumo errado ou que aponta a resposta: sai).
// Uso: node --experimental-strip-types evals/tutor-recall-run.ts   (TITLE_LIKE=%crase% escolhe o tema)
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { costUsd, generateJson, type GeminiUsage } from '../shared/ai/gemini.ts';
import { applyVerdicts, cleanQuestions, TutorQuestions, tutorQuestionsJsonSchema, tutorQuestionsPrompt, TutorSkeleton, tutorSkeletonJsonSchema, tutorSkeletonPrompt, TutorVerdicts, tutorVerdictsJsonSchema, tutorVerifyPrompt, type TutorInput } from '../shared/ai/tutor.ts';
import type { TutorQuestion } from '../shared/domain/tutor.ts';
import { evalAi } from './ai.ts';

const root = new URL('..', import.meta.url);
const env = Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const url = new URL(readFileSync(new URL('supabase/.temp/pooler-url', root), 'utf8').trim()); url.password = encodeURIComponent(env.SUPABASE_DB_PASSWORD!);
const db = new pg.Client({ connectionString: url.href, ssl: { rejectUnauthorized: false } }); await db.connect();
const { model, apiKey, price } = evalAi(env);
const { rows } = await db.query(`select title, subject_key, banca from public.tutor_lessons where cardinality(sources) = 0 and ($1::text is null or title ilike $1) order by created_at desc limit 1`, [process.env.TITLE_LIKE ?? null]);
await db.end();
const input: TutorInput = { banca: rows[0].banca, cargo: '', subject: rows[0].subject_key, title: rows[0].title, topics: [], law: [], format: '' };
let cost = 0;
const ask = async <T,>(schema: unknown, js: unknown, text: string, temperature = 0.4) => {
  const r = await generateJson({ apiKey, model, schema: schema as never, jsonSchema: js, temperature, thinkingLevel: 'low', parts: [{ text }] }) as { data: T; usage: GeminiUsage };
  cost += costUsd(r.usage, price); return r.data;
};
console.log(`tema: ${input.subject} — ${input.title}`);
const sk = await ask<TutorSkeleton>(TutorSkeleton, tutorSkeletonJsonSchema(), tutorSkeletonPrompt(input));
for (const part of ['construcao', 'reforco'] as const) {
  const q = await ask<TutorQuestions>(TutorQuestions, tutorQuestionsJsonSchema(), tutorQuestionsPrompt(input, sk, part));
  const kept = cleanQuestions(q.questoes as TutorQuestion[], { provided: [], subject: input.subject, concepts: sk.conceitos }).kept;
  const v = await ask<TutorVerdicts>(TutorVerdicts, tutorVerdictsJsonSchema(), tutorVerifyPrompt(input, kept), 0);
  const out = applyVerdicts(kept, v);
  console.log(`\n== ${part}: ${out.length}/${kept.length} aprovadas; resumo retirado em ${v.avaliacoes.filter((a) => a.relembrar_ruim).length}`);
  for (const x of kept) {
    const a = v.avaliacoes.find((y) => y.id === x.id);
    console.log(`\n[${x.id}] (${x.formato}) ${x.enunciado}\n  gabarito: ${x.gabarito}\n  relembrar: ${x.relembrar}\n  revisor: ${a?.aprovada ? 'aprovada' : `REPROVADA (${a?.motivo})`}${a?.relembrar_ruim ? ' · RESUMO RUIM' : ''}`);
  }
}
console.log(`\ncusto: US$ ${cost.toFixed(4)}`);
