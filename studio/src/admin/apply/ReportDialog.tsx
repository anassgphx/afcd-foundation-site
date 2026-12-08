// AFCD Apply → the "Report" choice on a call's Analytics: PDF, Word or Excel, over the charts' current filter (or every
// application) and an optional range of submission dates; applicants' answers only for people allowed to export.
import { useState } from 'react';
import { post, postDownload, ApiError } from '../api.ts';
import { Modal, useCan, useToast } from '../ui.tsx';
import { downloadDocx, printReport, type Report } from './reportKit.ts';
import './report-dialog.css';

type Format = 'pdf' | 'docx' | 'xlsx';
const FORMATS: { k: Format; label: string; ext: string; help: string }[] = [
  { k: 'pdf', label: 'PDF', ext: '.pdf', help: 'Cover, contents, page numbers and every chart, ready to print or share. Opens the print dialog: choose “Save as PDF”.' },
  { k: 'docx', label: 'Word', ext: '.docx', help: 'The same report as an editable Word document. Word asks to update the contents when it opens: answer Yes to fill in the page numbers.' },
  { k: 'xlsx', label: 'Excel', ext: '.xlsx', help: 'A summary sheet and one sheet per chart, with native Excel charts you can restyle, plus the figures behind them.' },
];

export function ReportDialog({ callId, filter, filterText, onClose }: { callId: string; filter: { all: unknown[] }; filterText: string[]; onClose: () => void }) {
  const can = useCan(); const toast = useToast();
  const filtered = filter.all.length > 0;
  const [format, setFormat] = useState<Format>('pdf');
  const [useFilter, setUseFilter] = useState(filtered);
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [answers, setAnswers] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const bad = !!(from && to && from > to);

  async function go() {
    setBusy(true); setErr('');
    const body = { ...(useFilter && filtered ? { filter } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), answers };
    try {
      if (format === 'xlsx') { const name = await postDownload(`/apply/calls/${callId}/report.xlsx`, body); toast(`${name} downloaded.${answers ? ' It holds personal data: keep it private.' : ''}`); }
      else {
        const d = await post<Report>(`/apply/calls/${callId}/report?format=${format}`, body);
        if (format === 'pdf') printReport(d);
        else { const name = await downloadDocx(d); toast(`${name} downloaded.${answers ? ' It holds personal data: keep it private.' : ''}`); }
      }
      onClose();
    } catch (e) { setErr(e instanceof ApiError ? e.message : (e as Error).message); } finally { setBusy(false); }
  }

  return <Modal title="Download a report" onClose={() => !busy && onClose()} footer={<>
    <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
    <button type="button" className="btn btn-primary" onClick={go} disabled={busy || bad}>{busy ? 'Preparing…' : format === 'pdf' ? 'Open the PDF' : `Download ${FORMATS.find((f) => f.k === format)!.label}`}</button></>}>
    <div className="modal-b rpd">
      <fieldset className="rpd-formats"><legend>Format</legend>
        {FORMATS.map((f) => <label key={f.k} className={`rpd-format${format === f.k ? ' on' : ''}`}>
          <input type="radio" name="rpd-format" value={f.k} checked={format === f.k} onChange={() => setFormat(f.k)} />
          <span className={`rpd-ic rpd-${f.k}`} aria-hidden="true">{f.ext.slice(1).toUpperCase()}</span>
          <span className="rpd-txt"><b>{f.label}</b><small>{f.help}</small></span></label>)}
      </fieldset>

      <fieldset className="rpd-opts"><legend>What it covers</legend>
        {filtered ? <label className="check"><input type="checkbox" checked={useFilter} onChange={(e) => setUseFilter(e.target.checked)} />
          <span>Only the applications the charts are filtered on<small className="rpd-sub">{filterText.join(' · ')}</small></span></label>
          : <p className="rpd-sub">Every application of the call. Filter the charts first to report on part of them.</p>}
        <div className="row">
          <label className="field"><span>Submitted from <em>(optional)</em></span><input className="input" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="field"><span>to <em>(optional)</em></span><input className="input" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-invalid={bad} /></label>
        </div>
        {bad && <p className="rpd-err">The start date is after the end date.</p>}
        {can('apply.export') && <label className="check rpd-answers"><input type="checkbox" checked={answers} onChange={(e) => setAnswers(e.target.checked)} />
          <span>Include applicants’ answers
            <small className="rpd-sub">{format === 'xlsx' ? 'Adds an “Applications” sheet (one row per application, one column per question) and the written answers.' : 'Adds the written answers to open questions, with each application’s reference.'} This is personal data: the download is recorded in the audit log. Sensitive questions are never included.</small></span></label>}
      </fieldset>
      {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}
    </div>
  </Modal>;
}
