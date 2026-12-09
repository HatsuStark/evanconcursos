import { Flag } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { markReported, REPORT_REASONS, sendQuestionReport, type QuestionReportReason } from '../lib/feedback.ts';

// Questões já relatadas nesta aba do navegador: o botão vira "Erro relatado" e não manda de novo.
const reported = new Set<string>();

// Relatar erro na questão, antes ou depois de responder. Vai para os relatos (/relatos) com o id da questão e o motivo;
// o detalhe escrito é opcional. A questão relatada sai da meta de questões. "Gabarito errado" só aparece depois de responder (antes, o estudante não viu o gabarito).
export function QuestionReport({ qid, answered }: { qid: string; answered: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<QuestionReportReason | null>(null);
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(reported.has(qid));

  if (done) return <span className="faint small" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><Flag size={13} /> Erro relatado. Obrigado, vamos conferir. Esta questão não conta para a meta.</span>;
  if (!open) return <button type="button" className="btn ghost sm" onClick={() => setOpen(true)}><Flag size={14} /> Relatar erro</button>;

  async function send() {
    if (!reason) return;
    setBusy(true); setError('');
    try { await sendQuestionReport(qid, reason, detail, answered); reported.add(qid); markReported(qc, qid); setDone(true); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="q-note" role="group" aria-label="Relatar erro na questão">
      <span className="muted small">O que está errado nesta questão?</span>
      <div className="chips-row">
        {REPORT_REASONS.filter((r) => answered || !r.afterOnly).map((r) => (
          <button key={r.key} type="button" className={'chip-btn' + (reason === r.key ? ' on' : '')} aria-pressed={reason === r.key} onClick={() => setReason(r.key)}>{r.label}</button>
        ))}
      </div>
      <textarea className="textarea" style={{ minHeight: 56 }} value={detail} onChange={(e) => setDetail(e.target.value)} maxLength={1000} placeholder="Detalhe, se quiser (opcional)" />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" className="btn sm" disabled={!reason || busy} onClick={send}>{busy ? <><span className="spinner" /> Enviando…</> : 'Enviar'}</button>
        <button type="button" className="btn ghost sm" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button>
      </div>
      {error && <p className="error" style={{ margin: 0 }}>{error}</p>}
    </div>
  );
}
