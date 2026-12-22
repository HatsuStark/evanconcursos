// Confere os planos ativos: sessão cujos artigos não batem com o assunto dela ("Condição, termo e encargo: CC, arts. 115 a
// 120", quando 115 a 120 é a representação). Com --aplicar: na lei que o edital enumera, a sessão ganha o nome oficial dos
// artigos (título, palavra-chave e título das tarefas); nas demais, a faixa errada vira a do capítulo certo e a apostila
// feita com ela sai (a nova é gerada ao abrir a sessão). O estudante recebe um aviso (plan_notices). Mesma regra da
// montagem de planos novos (shared/ai/plan-align.ts).
// Uso: node --experimental-strip-types scripts/align-sessions.ts [--aplicar] [--email <e-mail>]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { alignRefsToSubject } from '../shared/ai/plan-align.ts';
import { lawCite, strictLaws, type LawArticle } from '../shared/ai/plan-coverage.ts';
import { ownLawEntry, preferOfficial, type OwnNormRow } from '../shared/legal/norms.ts';
import { rangesLabel, resolveSessionRefs } from '../shared/legal/refs.ts';
import { lawByKey, type LawEntry } from '../shared/legal/registry.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = Object.fromEntries(readFileSync(join(root, '.env'), 'utf8').split(/\r?\n/)
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const args = process.argv.slice(2);
const APPLY = args.includes('--aplicar');
const EMAIL = args.includes('--email') ? args[args.indexOf('--email') + 1]?.toLowerCase() : undefined;
const TITLE = 'Corrigimos artigos que não batiam com o assunto da sessão';

const url = new URL(readFileSync(join(root, 'supabase', '.temp', 'pooler-url'), 'utf8').trim());
url.password = encodeURIComponent(env.SUPABASE_DB_PASSWORD!);
const db = new pg.Client({ connectionString: url.href, ssl: { rejectUnauthorized: false } });
await db.connect();
const q = async <T = Record<string, unknown>>(sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows as T[];

const shared = (await q<OwnNormRow & { owner_id: string | null }>(`select owner_id, law_key, short_name, name, urn, match_pattern from legal_norms where match_pattern is not null`));
const lawsFor = (owner: string): LawEntry[] => preferOfficial(shared.filter((r) => !r.owner_id || r.owner_id === owner).map(ownLawEntry).filter((l): l is LawEntry => !!l));

// Artigos de cada norma com o cabeçalho, uma consulta por norma.
const normArticles = new Map<string, LawArticle[] | null>();
async function articlesOf(law: LawEntry) {
  if (!normArticles.has(law.urn)) {
    const [norm] = await q<{ id: string }>(`select id from legal_norms where urn = $1`, [law.urn]);
    normArticles.set(law.urn, norm ? await q<LawArticle>(`select num, suffix, revoked, heading from legal_articles where norm_id = $1 order by ord`, [norm.id]) : null);
  }
  return normArticles.get(law.urn)!;
}

const plans = await q<{ id: string; owner_id: string; notice_id: string; email: string }>(`
  select p.id, p.owner_id, p.notice_id, u.email from study_plans p join auth.users u on u.id = p.owner_id
  where p.status = 'active' and p.active_version_id is not null ${EMAIL ? 'and lower(u.email) = $1' : ''} order by u.email`, EMAIL ? [EMAIL] : []);
let affected = 0, changed = 0, guides = 0;
for (const plan of plans) {
  const extra = lawsFor(plan.owner_id);
  const subjects = await q<{ id: string; name: string }>(`select id, name from notice_subjects where notice_id = $1 order by position`, [plan.notice_id]);
  const items: { subject: string; session: string; sessionId: string; date: string | null; text: string }[] = [];
  const updates: { id: string; title: string; keyword: string; refs: unknown; before: string; moved: boolean }[] = [];
  for (const subject of subjects) {
    const topics = await q<{ id: string; text: string }>(`select id, text from notice_topics where subject_id = $1 order by position`, [subject.id]);
    const sessions = await q<{ id: string; title: string; keyword: string; topic_ids: string[]; law_refs: unknown }>(
      `select id, title, keyword, topic_ids, law_refs from study_sessions where subject_id = $2 and id in (select session_id from tasks where plan_id = $1 and superseded_in_version is null) order by position`, [plan.id, subject.id]);
    if (!sessions.length) continue;
    const text = new Map(topics.map((t) => [t.id, t.text]));
    const list = sessions.map((s) => ({ id: s.id, title: s.title, keyword: s.keyword, refs: resolveSessionRefs(s.law_refs, s.title, s.topic_ids.map((id) => text.get(id) ?? ''), subject.name, extra) }));
    const laws = new Map<string, LawArticle[] | null>();
    for (const key of new Set(list.flatMap((s) => s.refs.map((r) => r.law)))) { const law = lawByKey(key, extra); laws.set(key, law ? await articlesOf(law) : null); }
    const r = alignRefsToSubject(list, (k) => laws.get(k), (k) => lawCite(k, extra), strictLaws(topics.map((t) => t.text), subject.name, extra));
    if (!r.fixes.length) continue;
    const dates = await q<{ session_id: string; date: Date }>(`select session_id, min(date) date from tasks where plan_id = $1 and superseded_in_version is null and kind = 'theory' and session_id = any($2::uuid[]) group by session_id`,
      [plan.id, [...new Set(r.fixes.map((f) => list[f.index]!.id))]]);
    for (const i of new Set(r.fixes.map((f) => f.index))) {
      const s = r.sessions[i]!;
      updates.push({ id: s.id, title: s.title, keyword: s.keyword, refs: (s.refs ?? []).filter((x) => x.ranges.length), before: list[i]!.title,
        moved: r.fixes.some((f) => f.index === i && f.kind === 'move') });
    }
    for (const f of r.fixes) {
      const id = list[f.index]!.id, d = dates.find((x) => x.session_id === id)?.date;
      items.push({ subject: subject.name, session: f.after, sessionId: id, date: d ? d.toISOString().slice(0, 10) : null,
        text: f.kind === 'move'
          ? `“${f.after}” agora estuda ${lawCite(f.law, extra)}, ${rangesLabel({ law: f.law, ranges: [f.to] })}, no lugar de ${rangesLabel({ law: f.law, ranges: [f.from] })}, que tratam de outro assunto.`
          : `“${f.before}” passou a se chamar “${f.after}”, o assunto dos artigos que ela estuda; as questões seguem esse assunto.` });
    }
  }
  if (!items.length) continue;
  affected++; changed += updates.length;
  console.log(`\n${plan.email} (plano ${plan.id.slice(0, 8)})`);
  for (const u of updates) console.log(`  "${u.before}"\n   → "${u.title}" [${u.keyword}]`);
  if (!APPLY) continue;
  await db.query('begin');
  try {
    for (const u of updates) {
      await db.query(`update study_sessions set title = $2, keyword = $3, law_refs = $4::jsonb where id = $1`, [u.id, u.title, u.keyword, JSON.stringify(u.refs)]);
      await db.query(`update tasks set title = replace(title, $2, $3) where session_id = $1 and superseded_in_version is null`, [u.id, u.before, u.title]);
      // Assuntos do banco de questões e triagem da sessão foram feitos pelo nome velho: refeitos na próxima busca.
      await db.query(`delete from qbank_session_maps where session_id = $1`, [u.id]);
      await db.query(`delete from qbank_relevance where session_id = $1`, [u.id]);
      // Apostila feita com os artigos errados (faixa movida): a chave nova (título e artigos) gera outra; esta sai para não
      // servir de "semelhante" a uma sessão que estude de fato aqueles artigos. Áudio dela junto (o arquivo fica no bucket).
      // Na sessão renomeada a apostila já era dos artigos certos e fica.
      if (!u.moved) continue;
      const gone = await q(`with g as (delete from study_guides where title = $1 returning cache_key)
        , a as (delete from guide_audio where cache_key in (select cache_key from g) returning 1) select count(*)::int n from g`, [u.before]);
      guides += Number(gone[0]?.n ?? 0);
    }
    await db.query(`insert into plan_notices (owner_id, plan_id, kind, title, items) values ($1, $2, 'coverage', $3, $4::jsonb)`, [plan.owner_id, plan.id, TITLE, JSON.stringify(items)]);
    await db.query('commit');
  } catch (e) { await db.query('rollback'); throw e; }
}
console.log(`\n${plans.length} planos ativos; ${affected} com artigos fora do assunto (${changed} sessões). ${APPLY ? `Corrigidos e avisados; ${guides} apostilas apagadas.` : 'Nada gravado (use --aplicar).'}`);
await db.end();
