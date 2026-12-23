// Edge Function "guide-lesson": roteiro de professor de uma parte da aula falada da apostila.
// POST {guideId, part} → {text} (text null: a parte não passou na conferência; o app lê pelas regras).
// O material vem sempre da apostila salva, nunca do navegador. Cada parte é escrita uma vez por versão do prompt, modelo
// e material, e reaproveitada por quem ouvir a mesma apostila. Até 2 tentativas: a segunda recebe os problemas da primeira.
import { GeminiError, generateJson, type GeminiUsage } from '../../../shared/ai/gemini.ts';
import { checkLesson, LESSON_THINKING, LESSON_VERSION, lessonPlan, lessonPrompt } from '../../../shared/ai/lesson.ts';
import { lessonJsonSchema, LessonSchema } from '../../../shared/ai/lesson-schema.ts';
import { aiFor, keyFor } from '../_shared/ai.ts';
import { adminClient, CORS, json, logUsage, requireUser } from '../_shared/http.ts';

const ATTEMPTS = 2, TIMEOUT_MS = 60_000;

async function sha256Hex(text: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Método não permitido.' });
  const auth = await requireUser(req);
  if (auth instanceof Response) return auth;
  const body = await req.json().catch(() => ({}));
  const admin = adminClient();
  const model = Deno.env.get('LESSON_MODEL') || aiFor('guide').model;
  try {
    const guideId = String(body.guideId ?? '');
    const { data: guide } = await auth.client.from('study_guides').select('id, content').eq('id', guideId).maybeSingle();
    if (!guide) return json(404, { error: 'Apostila não encontrada.' });
    const part = lessonPlan(guide.content)?.find((p) => p.key === String(body.part ?? ''));
    if (!part) return json(404, { error: 'Parte da aula não encontrada.' });
    const banca = guide.content.perfil_banca?.banca?.trim() || undefined;
    const key = await sha256Hex([LESSON_VERSION, model, banca ?? '', part.kind, part.material].join('\n'));
    const { data: saved } = await admin.from('guide_lessons').select('status, text').eq('cache_key', key).maybeSingle();
    if (saved) return json(200, { text: saved.status === 'ok' ? saved.text : null, cached: true });

    let issues: string[] = [], text = '';
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const started = Date.now();
      let usage: GeminiUsage | null = null;
      const prompt = lessonPrompt(part, banca) + (issues.length ? `\n\nA versão anterior foi recusada na conferência: ${issues.join('; ')}. Corrija isso.` : '');
      try {
        const r = await generateJson({ apiKey: keyFor(model), model, parts: [{ text: prompt }], schema: LessonSchema, jsonSchema: lessonJsonSchema, thinkingLevel: LESSON_THINKING, timeoutMs: TIMEOUT_MS });
        usage = r.usage;
        const c = checkLesson(r.data.texto, part);
        text = c.text; issues = c.issues;
        await logUsage(admin, { ownerId: auth.user.id, operation: 'guide_lesson', model, promptVersion: LESSON_VERSION, usage, latencyMs: Date.now() - started, status: 'ok', error: issues.join('; ') || undefined });
        if (c.ok) break;
      } catch (err) {
        if (err instanceof GeminiError && err.usage) usage = err.usage;
        const message = err instanceof Error ? err.message : String(err);
        await logUsage(admin, { ownerId: auth.user.id, operation: 'guide_lesson', model, promptVersion: LESSON_VERSION, usage, latencyMs: Date.now() - started, status: 'error', error: message }).catch(() => {});
        // Falha da IA (fora do ar, tempo): não grava; a próxima escuta tenta de novo.
        return json(502, { error: 'Não foi possível preparar a aula agora.', detail: message.slice(0, 300) });
      }
    }
    const ok = issues.length === 0;
    await admin.from('guide_lessons').upsert({ cache_key: key, guide_id: guide.id, part_key: part.key, status: ok ? 'ok' : 'failed', text: ok ? text : null, issues, model, prompt_version: LESSON_VERSION });
    return json(200, { text: ok ? text : null, cached: false });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return json(502, { error: 'Não foi possível preparar a aula agora.', detail: message.slice(0, 300) });
  }
});
