// Tempo da Aula guiada até a primeira pergunta e da revisão de conceitos, no fluxo da função tutor, sobre o tema de uma
// aula real já guardada (tutor_lessons). Esqueleto do roteiro → em paralelo material dos conceitos, diagnóstico e
// construção (conferidos com raciocínio baixo) e reforço; revisão em blocos de 3 conceitos em paralelo.
// Uso: node --experimental-strip-types evals/tutor-timing.ts   (TITLE_LIKE=%crase% escolhe o tema)
// Medição de 2026-12-01 no fluxo antigo (roteiro inteiro → início com reforço → revisor médio), Gemini lento: roteiro
// 77 s, início 131 s, revisor médio 100 s (baixo: 7 s); revisão de 5 conceitos 62 s + revisor médio 94 s.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { costUsd, generateJson, type GeminiUsage } from '../shared/ai/gemini.ts';
import {
  cleanQuestions, mergeDetails, TutorDetails, tutorDetailsJsonSchema, tutorDetailsPrompt, TutorQuestions, tutorQuestionsJsonSchema, tutorQuestionsPrompt,
  tutorReviewPrompt, TutorSkeleton, tutorSkeletonJsonSchema, tutorSkeletonPrompt, TutorVerdicts, tutorVerdictsJsonSchema, tutorVerifyPrompt, type TutorInput,
} from '../shared/ai/tutor.ts';
import type { TutorQuestion } from '../shared/domain/tutor.ts';
import { evalAi } from './ai.ts';

const root = new URL('..', import.meta.url);
const env = Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const url = new URL(readFileSync(new URL('supabase/.temp/pooler-url', root), 'utf8').trim()); url.password = encodeURIComponent(env.SUPABASE_DB_PASSWORD!);
const db = new pg.Client({ connectionString: url.href, ssl: { rejectUnauthorized: false } }); await db.connect();
const { model, apiKey, price } = evalAi(env);
const { rows } = await db.query(`select title, subject_key, banca from public.tutor_lessons where cardinality(sources) = 0 and ($1::text is null or title ilike $1)
  order by created_at desc limit 1`, [process.env.TITLE_LIKE ?? null]);
await db.end();
const l = rows[0];
const input: TutorInput = { banca: l.banca, cargo: '', subject: l.subject_key, title: l.title, topics: [], law: [], format: '' };
console.log(`tema: ${l.subject_key} — ${l.title}`);
let total = 0;
const T0 = Date.now(), at = () => `${((Date.now() - T0) / 1000).toFixed(1).padStart(5)} s`;
async function ask<T>(name: string, schema: unknown, jsonSchema: unknown, text: string, temperature = 0.4): Promise<T> {
  const t0 = Date.now();
  const r = await generateJson({ apiKey, model, schema: schema as never, jsonSchema, temperature, thinkingLevel: 'low', parts: [{ text }] }) as { data: T; usage: GeminiUsage };
  total += costUsd(r.usage, price);
  console.log(`${at()}  ${name.padEnd(30)} levou ${((Date.now() - t0) / 1000).toFixed(1)} s · saída ${r.usage.outputTokens}`);
  return r.data;
}

const sk = await ask<TutorSkeleton>('esqueleto', TutorSkeleton, tutorSkeletonJsonSchema(), tutorSkeletonPrompt(input));
const verified = async (name: string, part: 'construcao' | 'reforco') => {
  const q = await ask<TutorQuestions>(name, TutorQuestions, tutorQuestionsJsonSchema(), tutorQuestionsPrompt(input, sk, part));
  const kept = cleanQuestions(q.questoes as TutorQuestion[], { provided: [], subject: input.subject, concepts: sk.conceitos }).kept;
  await ask(`conferência ${name} (${kept.length})`, TutorVerdicts, tutorVerdictsJsonSchema(), tutorVerifyPrompt(input, kept), 0);
};
const details = ask<TutorDetails>('material dos conceitos', TutorDetails, tutorDetailsJsonSchema(), tutorDetailsPrompt(input, sk));
const reforco = verified('reforço', 'reforco');
await Promise.all([details, verified('diagnóstico+construção', 'construcao')]);
console.log(`${at()}  >>> primeira pergunta pronta (material com explicação em ${mergeDetails(sk, await details)?.conceitos.filter((c) => c.explicacao !== c.essencial).length} de ${sk.conceitos.length} conceitos)`);
await reforco;

const T1 = Date.now();
const concepts = sk.conceitos.slice(0, 6).map((c, i) => ({ id: `k${i + 1}`, nome: c.nome, essencial: c.essencial, base: c.base, subject: input.subject, banca: input.banca, recent: [], level: '' }));
await Promise.all([concepts.slice(0, 3), concepts.slice(3)].filter((c) => c.length).map(async (part, k) => {
  const r = await ask<TutorQuestions>(`revisão bloco ${k + 1} (${part.length})`, TutorQuestions, tutorQuestionsJsonSchema(), tutorReviewPrompt(part, []), 0.5);
  await ask(`conferência revisão bloco ${k + 1}`, TutorVerdicts, tutorVerdictsJsonSchema(), tutorVerifyPrompt(input, r.questoes.map((q) => ({ ...q, etapa: 'revisao' })) as TutorQuestion[]), 0);
}));
console.log(`revisão de ${concepts.length} conceitos: ${((Date.now() - T1) / 1000).toFixed(1)} s`);
console.log(`custo total: US$ ${total.toFixed(4)}`);
