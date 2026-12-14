// Casos interativos da apostila no fluxo em partes do servidor: roteiro, depois as seções em paralelo (com o formato da
// banca) e a prática. Mostra tempo e saída de cada parte, os casos de cada seção e a conferência.
// Uso: node --experimental-strip-types evals/guide-cases-run.ts [n-sessões=2]   (SESSION_LIKE=%crase% escolhe; ROLE_LIKE=%oficial% o cargo; FORMAT='certo e errado'; SHOW=1 mostra o texto)
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { costUsd, generateJson, type GeminiUsage } from '../shared/ai/gemini.ts';
import { caseText } from '../shared/ai/guide-cases.ts';
import {
  GuideOutline, guideOutlineJsonSchema, GuidePractice, guidePracticeJsonSchema, guidePrompt, GuideSections, guideSectionsJsonSchema, guideStage, mergeGuide,
  sectionGroups, sourceRef, studiedNote, textFromOutline, verifyGuide,
} from '../shared/ai/guide.ts';
import { lawExcerpts } from '../shared/legal/excerpt.ts';
import { findLawRefs, inRanges } from '../shared/legal/refs.ts';
import { lawByKey } from '../shared/legal/registry.ts';
import { evalAi } from './ai.ts';

const root = new URL('..', import.meta.url);
const env = Object.fromEntries(readFileSync(new URL('.env', root), 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const url = new URL(readFileSync(new URL('supabase/.temp/pooler-url', root), 'utf8').trim()); url.password = encodeURIComponent(env.SUPABASE_DB_PASSWORD!);
const db = new pg.Client({ connectionString: url.href, ssl: { rejectUnauthorized: false } }); await db.connect();
const n = Number(process.argv[2] ?? 2), format = process.env.FORMAT ?? '';
const { model, apiKey, price } = evalAi(env);
const { rows: [notice] } = await db.query(`select id, board, role_name from public.notices where status = 'reviewed' and ($1::text is null or role_name ilike $1) order by created_at desc limit 1`, [process.env.ROLE_LIKE ?? null]);
const { rows: sessions } = await db.query(
  `select ss.title, s.name subject, array(select t.text from public.notice_topics t where t.id = any(ss.topic_ids)) topics
   from public.study_sessions ss join public.notice_subjects s on s.id = ss.subject_id join public.study_plans p on p.active_version_id = ss.plan_version_id
   where p.notice_id = $1 and ($3::text is null or ss.title ilike $3) order by (ss.title ~ 'arts?\.') desc, random() limit $2`, [notice.id, n, process.env.SESSION_LIKE ?? null]);

const { rows: done } = await db.query(`select t.title from public.tasks t join public.study_plans p on p.id = t.plan_id where p.notice_id = $1 and t.kind = 'theory' and t.done_at is not null order by t.done_at desc limit 80`, [notice.id]);
const studied = done.map((d) => String(d.title));
// Bordões e definições no texto corrido (linha de base em 2026-12-14: 8 "na prática" e 7 "ou seja" por apostila).
const TICS = { 'na prática': /na prática/gi, imagine: /\bimagine\b/gi, 'ou seja/isto é': /ou seja|isto é/gi, ', que é': /,\s+que (é|são|significa)\b/gi, guarde: /\bguarde\b/gi, 'a banca/prova…': /\ba (banca|prova) (\w+ ){0,2}(gosta|cobra|costuma)/gi };

for (const s of sessions) {
  const provided: { lawKey: string; label: string; num: number; suffix: string; text: string }[] = [];
  for (const r of findLawRefs(s.title, s.subject).filter((x) => x.ranges.length)) {
    const law = lawByKey(r.law)!;
    const { rows } = await db.query(`select a.label, a.num, a.suffix, a.text from public.legal_articles a join public.legal_norms n on n.id = a.norm_id where n.urn = $1 and a.num between $2 and $3 order by a.ord`,
      [law.urn, Math.min(...r.ranges.map((x) => x.from)), Math.max(...r.ranges.map((x) => x.to))]);
    provided.push(...rows.filter((a) => inRanges(r.ranges, a.num, a.suffix)).slice(0, 25).map((a) => ({ lawKey: r.law, ...a })));
  }
  const texts = lawExcerpts(provided, [s.title, ...s.topics].join('\n'));
  const law = provided.map((p, i) => ({ ref: sourceRef(p.lawKey, p.label), text: texts[i]! }));
  const base = { depth: 'completa' as const, banca: notice.board, cargo: notice.role_name, subject: s.subject, title: s.title, topics: s.topics, law, format, notes: [studiedNote(studied)] };
  const usage: GeminiUsage = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 };
  const T0 = Date.now(), at = () => `${Math.round((Date.now() - T0) / 1000)}s`;
  const ask = async <T,>(name: string, schema: never, jsonSchema: unknown, text: string): Promise<T> => {
    const r = await generateJson({ apiKey, model, schema, jsonSchema, temperature: 0.3, thinkingLevel: 'low', parts: [{ text }] }) as { data: T; usage: GeminiUsage };
    usage.inputTokens += r.usage.inputTokens; usage.outputTokens += r.usage.outputTokens; usage.thinkingTokens += r.usage.thinkingTokens;
    console.log(`  ${at().padStart(4)}  ${name} (saída ${r.usage.outputTokens})`);
    return r.data;
  };
  console.log(`\n■ ${s.subject} · ${s.title} · ${law.length} artigos`);
  const practice = ask<GuidePractice>('prática', GuidePractice as never, guidePracticeJsonSchema(), guidePrompt({ ...base, part: 'pratica' }));
  const outline = await ask<GuideOutline>('roteiro', GuideOutline as never, guideOutlineJsonSchema(), guidePrompt({ ...base, part: 'texto', stage: guideStage({ kind: 'roteiro' }) }));
  const state = textFromOutline(outline);
  await Promise.all(sectionGroups(outline.secoes.length).map(async (indices) => {
    const r = await ask<GuideSections>(`seções ${indices.map((i) => i + 1).join(',')}`, GuideSections as never, guideSectionsJsonSchema(), guidePrompt({ ...base, part: 'texto', stage: guideStage({ kind: 'secoes', outline, indices }) }));
    indices.forEach((i, k) => { const x = r.secoes[k]; if (x) state.secoes[i] = { ...state.secoes[i]!, texto: x.texto, casos: x.casos ?? [] }; });
  }));
  const p = await practice;
  const v = verifyGuide(mergeGuide(state, p), provided, s.subject);
  const raw = state.secoes.reduce((a, x) => a + x.casos.length, 0), kept = v.guide.secoes.reduce((a, x) => a + (x.casos?.length ?? 0), 0);
  console.log(`  total ${at()} · US$ ${costUsd(usage, price).toFixed(4)} · saída ${usage.outputTokens} · casos ${kept}/${raw} válidos · questões finais ${v.guide.questoes.length} · perguntas ${v.guide.perguntas.length}`);
  console.log(`  citações não verificáveis: ${v.unverified.join('; ') || 'nenhuma'}`);
  const prose = [v.guide.introducao, ...v.guide.secoes.map((x) => x.texto)].join('\n');
  console.log(`  ${prose.length} caracteres · bordões: ${Object.entries(TICS).map(([k, re]) => `${k} ${(prose.match(re) ?? []).length}`).join(' · ')}`);
  if (process.env.SHOW) console.log(prose);
  for (const sec of v.guide.secoes) {
    const paras = sec.texto.split(/\n\s*\n|\n/).filter((x) => x.trim()).length;
    console.log(`  — ${sec.titulo} (${sec.prioridade}, ${paras} parágrafos): ${(sec.casos ?? []).map((c) => `${c.tipo}@${c.apos}`).join(' ') || 'sem casos'}`);
    for (const c of sec.casos ?? []) console.log(`      ${caseText(c)}  [opções: ${c.opcoes.join(' / ')}]`);
  }
}
await db.end();
