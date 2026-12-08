// Edge Function "feedback": recebe relato de bug ou sugestão do balão do app, grava em public.feedback e avisa por
// e-mail (Resend) quando RESEND_API_KEY e FEEDBACK_EMAIL estão configurados. Sem eles, fica só no banco.
// POST {kind: 'bug'|'sugestao'|'outro', message, page?, userAgent?} → {ok: true}
// Erro numa questão: {kind: 'questao', qid, reason, answered, message?}; o texto é opcional (o motivo já diz o problema), e o
// e-mail leva o começo do enunciado e o gabarito, para conferir sem abrir o app.
import { adminClient, CORS, isAdmin, json, requireUser } from '../_shared/http.ts';

const KINDS = { bug: 'Bug', sugestao: 'Sugestão', outro: 'Outro', questao: 'Erro na questão' } as const;
const REASONS: Record<string, string> = {
  gabarito: 'Gabarito errado', enunciado: 'Erro no enunciado', alternativas: 'Alternativas com problema', desatualizada: 'Desatualizada (lei mudou)',
  fora_tema: 'Fora do tema da aula', exibicao: 'Problema de exibição (texto, imagem, formatação)', outro: 'Outro',
};
const DAILY_LIMIT = 20;
const env = (k: string) => Deno.env.get(k) ?? '';
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

async function sendEmail(subject: string, html: string, replyTo: string | undefined) {
  const key = env('RESEND_API_KEY'), to = env('FEEDBACK_EMAIL');
  if (!key || !to) return false;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: env('FEEDBACK_FROM') || 'Evan Concursos <onboarding@resend.dev>',
      to: to.split(',').map((e) => e.trim()).filter(Boolean),
      subject, html, ...(replyTo ? { reply_to: replyTo } : {}),
    }),
  });
  if (!res.ok) console.error('resend:', res.status, await res.text().catch(() => ''));
  return res.ok;
}

const STATUSES = ['novo', 'resolvido', 'descartado'];

// {action: 'list', status?} → {items} | {action: 'update', id, status?, note?} → {ok}
async function handleAdmin(body: Record<string, unknown>, email: string) {
  if (!isAdmin(email)) return json(403, { error: 'Acesso restrito.' });
  const db = adminClient();
  if (body.action === 'list') {
    let q = db.from('feedback').select('id, email, kind, message, page, user_agent, emailed, status, admin_note, created_at, resolved_at, qid, reason, answered')
      .order('created_at', { ascending: false }).limit(200);
    if (STATUSES.includes(String(body.status))) q = q.eq('status', String(body.status));
    const { data, error } = await q;
    if (error) return json(500, { error: 'Falha ao listar.', detail: error.message });
    return json(200, { items: data });
  }
  const patch: Record<string, unknown> = {};
  if (body.status !== undefined) {
    if (!STATUSES.includes(String(body.status))) return json(400, { error: 'Status inválido.' });
    patch.status = body.status;
    patch.resolved_at = body.status === 'novo' ? null : new Date().toISOString();
  }
  if (body.note !== undefined) patch.admin_note = String(body.note).slice(0, 2000) || null;
  const { error } = await db.from('feedback').update(patch).eq('id', String(body.id ?? ''));
  if (error) return json(500, { error: 'Falha ao salvar.', detail: error.message });
  return json(200, { ok: true });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Método não permitido.' });
  const auth = await requireUser(req, { ai: false });
  if (auth instanceof Response) return auth;
  const { user } = auth;
  const body = await req.json().catch(() => ({}));
  if (body.action === 'list' || body.action === 'update') return handleAdmin(body, user.email ?? '');
  const kind = String(body.kind ?? '') as keyof typeof KINDS;
  if (!(kind in KINDS)) return json(400, { error: 'Escolha o tipo do relato.' });
  const isQuestion = kind === 'questao';
  const qid = isQuestion ? String(body.qid ?? '').slice(0, 100) : '';
  const reason = isQuestion ? String(body.reason ?? '') : '';
  if (isQuestion && (!qid || !(reason in REASONS))) return json(400, { error: 'Escolha o que está errado na questão.' });
  const typed = String(body.message ?? '').trim().slice(0, 4000);
  const message = isQuestion && typed.length < 3 ? REASONS[reason]! : typed;
  if (message.length < 3) return json(400, { error: 'Escreva o que aconteceu.' });
  const page = String(body.page ?? '').slice(0, 500) || null;
  const userAgent = String(body.userAgent ?? '').slice(0, 500) || null;

  const admin = adminClient();
  const since = new Date(Date.now() - 86400_000).toISOString();
  const { count } = await admin.from('feedback').select('id', { count: 'exact', head: true }).eq('owner_id', user.id).gte('created_at', since);
  if ((count ?? 0) >= DAILY_LIMIT) return json(403, { error: 'Muitos relatos hoje. Tente de novo amanhã.' });

  const { data: row, error } = await admin.from('feedback')
    .insert({ owner_id: user.id, email: user.email, kind, message, page, user_agent: userAgent,
      ...(isQuestion ? { qid, reason, answered: body.answered === true } : {}) }).select('id').single();
  if (error) return json(500, { error: 'Não foi possível enviar agora.', detail: error.message });

  let questionHtml = '';
  if (isQuestion) {
    const { data: q } = await admin.from('qbank_questions').select('payload, gabarito').eq('qid', qid).maybeSingle();
    const text = String((q?.payload as { enunciado?: string } | null)?.enunciado ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    questionHtml = `<p><b>Questão:</b> ${esc(qid)} · <b>Motivo:</b> ${esc(REASONS[reason]!)} · ${body.answered === true ? 'depois de responder' : 'antes de responder'}<br>`
      + `<b>Gabarito:</b> ${esc(String(q?.gabarito ?? '—'))}<br><b>Enunciado:</b> ${esc(text.slice(0, 400))}${text.length > 400 ? '…' : ''}</p>`;
  }
  const html = `<h2>${KINDS[kind]}</h2>${questionHtml}<p style="white-space:pre-wrap">${esc(message)}</p><hr>`
    + `<p><b>De:</b> ${esc(user.email ?? '')}<br><b>Página:</b> ${esc(page ?? '—')}<br><b>Navegador:</b> ${esc(userAgent ?? '—')}<br><b>ID:</b> ${row.id}</p>`;
  const sent = await sendEmail(`[Evan] ${KINDS[kind]}: ${message.slice(0, 60).replace(/\s+/g, ' ')}`, html, user.email).catch((e) => { console.error('resend:', e); return false; });
  if (sent) await admin.from('feedback').update({ emailed: true }).eq('id', row.id);
  return json(200, { ok: true });
});
