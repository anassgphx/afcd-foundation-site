// AFCD Apply → the "Report" choice on a call's Analytics: PDF, Word or Excel, over the charts' current filter (or every
// application) and an optional range of submission dates; applicants' answers only for people allowed to export.
// Beside the choices, a small picture of the file: its cover with the AFCD logo, the donor's and the program's poster.
import { useEffect, useState } from 'react';
import { api, post, postDownload, ApiError } from '../api.ts';
import { Icon, Modal, useCan, useToast } from '../ui.tsx';
import { downloadDocx, printReport, type Report } from './reportKit.ts';
import './report-dialog.css';

type Format = 'pdf' | 'docx' | 'xlsx';
type Pic = { url: string; w: number; h: number };
type Cover = { title: string; reference: string; program: string | null; poster: Pic | null; donors: { id: string; name: string; logo: Pic | null }[] };
const FORMATS: { k: Format; label: string; help: string; next: string; go: string }[] = [
  { k: 'pdf', label: 'PDF', help: 'To print or share', go: 'Create PDF', next: 'Next, choose “Save as PDF” in the print window.' },
  { k: 'docx', label: 'Word', help: 'To edit the text', go: 'Download Word', next: 'When Word asks to update the contents, choose Yes.' },
  { k: 'xlsx', label: 'Excel', help: 'For the numbers and charts', go: 'Download Excel', next: 'One sheet for each chart.' },
];
type Period = 'all' | '7' | '30' | 'dates';
const PERIODS: [Period, string][] = [['all', 'All dates'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['dates', 'Choose dates']];
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const back = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n + 1); return iso(d); };

export function ReportDialog({ callId, total, chosen, filter, filterText, onClose }: {
  callId: string; /** applications in the call */ total: number; /** those the charts' filter selects */ chosen: number | null;
  filter: { all: unknown[] }; filterText: string[]; onClose: () => void }) {
  const can = useCan(); const toast = useToast();
  const filtered = filter.all.length > 0;
  const [format, setFormat] = useState<Format>('pdf');
  const [useFilter, setUseFilter] = useState(filtered);
  const [period, setPeriod] = useState<Period>('all');
  const [d1, setD1] = useState(''); const [d2, setD2] = useState('');
  const [answers, setAnswers] = useState(false);
  const [short, setShort] = useState(false); const [off, setOff] = useState<string[]>([]);   // donors left out of the cover
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [cover, setCover] = useState<Cover | null>(null);
  useEffect(() => { api<Cover>(`/apply/calls/${callId}/report`).then(setCover).catch(() => {}); }, [callId]);

  const from = period === 'dates' ? d1 : period === 'all' ? '' : back(+period), to = period === 'dates' ? d2 : '';
  const bad = !!(from && to && from > to);
  const donors = (cover?.donors ?? []).filter((x) => !off.includes(x.id)).slice(0, 4), withAnswers = answers && !short;
  const f = FORMATS.find((x) => x.k === format)!;
  const n = useFilter && filtered ? chosen : total;

  async function go() {
    setBusy(true); setErr('');
    const body = { ...(useFilter && filtered ? { filter } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), answers: withAnswers, length: short ? 'short' : 'full', ...(cover ? { donors: donors.map((x) => x.id) } : {}) };
    try {
      if (format === 'xlsx') { const name = await postDownload(`/apply/calls/${callId}/report.xlsx`, body); toast(`${name} downloaded.${answers ? ' It holds personal data: keep it private.' : ''}`); }
      else {
        const d = await post<Report>(`/apply/calls/${callId}/report?format=${format}`, body);
        if (format === 'pdf') await printReport(d);
        else { const name = await downloadDocx(d); toast(`${name} downloaded.${answers ? ' It holds personal data: keep it private.' : ''}`); }
      }
      onClose();
    } catch (e) { setErr(e instanceof ApiError ? e.message : (e as Error).message); } finally { setBusy(false); }
  }

  return <Modal title="Download a report" onClose={() => !busy && onClose()} footer={<>
    <p className="rpd-next" aria-live="polite">{f.next}</p>
    <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
    <button type="button" className="btn btn-primary rpd-go" onClick={go} disabled={busy || bad} aria-busy={busy}>{busy ? <><i className="rpd-spin" aria-hidden="true" />Preparing…</> : f.go}</button></>}>
    <div className="modal-b rpd">
      <div className="rpd-main">
        <fieldset><legend>Format</legend>
          <div className="rpd-formats">{FORMATS.map((x) => <label key={x.k} className="rpd-format">
            <input type="radio" name="rpd-format" value={x.k} checked={format === x.k} onChange={() => setFormat(x.k)} />
            <FileIcon k={x.k} /><span><b>{x.label}</b><small>{x.help}</small></span></label>)}</div>
        </fieldset>

        {filtered && <fieldset><legend>Applications</legend>
          <div className="rpd-seg">
            <label><input type="radio" name="rpd-scope" checked={useFilter} onChange={() => setUseFilter(true)} /><span>Filtered{chosen !== null ? ` (${chosen})` : ''}</span></label>
            <label><input type="radio" name="rpd-scope" checked={!useFilter} onChange={() => setUseFilter(false)} /><span>All ({total})</span></label></div>
          {useFilter && <p className="rpd-sub"><bdi>{filterText.join(' · ')}</bdi></p>}
        </fieldset>}

        <fieldset><legend>Submitted</legend>
          <div className="rpd-seg">{PERIODS.map(([k, l]) => <label key={k}><input type="radio" name="rpd-period" checked={period === k} onChange={() => setPeriod(k)} /><span>{l}</span></label>)}</div>
          {period === 'dates' && <div className="rpd-dates">
            <label className="field"><span>From</span><input className="input" type="date" value={d1} max={d2 || undefined} onChange={(e) => setD1(e.target.value)} aria-invalid={bad} aria-describedby={bad ? 'rpd-bad' : undefined} /></label>
            <label className="field"><span>To</span><input className="input" type="date" value={d2} min={d1 || undefined} onChange={(e) => setD2(e.target.value)} aria-invalid={bad} aria-describedby={bad ? 'rpd-bad' : undefined} /></label></div>}
          {bad && <p className="rpd-err" id="rpd-bad" role="alert">The start date is after the end date.</p>}
        </fieldset>

        <fieldset><legend>Length</legend>
          <div className="rpd-seg">
            <label><input type="radio" name="rpd-length" checked={!short} onChange={() => setShort(false)} /><span>Full report</span></label>
            <label><input type="radio" name="rpd-length" checked={short} onChange={() => setShort(true)} /><span>Short, for donors</span></label></div>
          <p className="rpd-sub">{short ? 'Main figures, who applied and who was selected. Leaves out each question and the advice for the next call.' : 'Everything, with a chart for each question of the form.'}</p>
        </fieldset>

        {!!cover?.donors.length && <fieldset><legend>Donor logo on the cover</legend>
          <div className="rpd-donors">{cover.donors.map((x) => <label key={x.id}><input type="checkbox" checked={donors.includes(x)} disabled={!donors.includes(x) && donors.length >= 4} onChange={(e) => setOff((o) => (e.target.checked ? o.filter((i) => i !== x.id) : [...o, x.id]))} />
            {x.logo && <img src={x.logo.url} alt="" width={x.logo.w} height={x.logo.h} />}<span dir="auto">{x.name}{!x.logo && <small>No logo yet: the name is shown</small>}</span></label>)}</div>
        </fieldset>}

        {can('apply.export') && !short && <label className="rpd-answers">
          <span><b>Include applicants’ answers</b><small>{answers ? 'Personal data: keep the file private. This download is recorded in the activity log.' : 'Off: the report shows totals only and names no one.'}</small></span>
          <input type="checkbox" role="switch" checked={answers} onChange={(e) => setAnswers(e.target.checked)} /></label>}
        {err && <div className="notice n-warn" role="alert"><div>{err}</div></div>}
      </div>

      <div className="rpd-side" aria-hidden="true"><Preview format={format} cover={cover} donors={donors} n={n} answers={withAnswers} /></div>
    </div>
  </Modal>;
}

/** A sheet of paper with a folded corner, in the colour people know the format by. */
function FileIcon({ k }: { k: Format }) {
  return <svg className={`rpd-ic rpd-${k}`} width="30" height="36" viewBox="0 0 30 36" aria-hidden="true">
    <path d="M4 0h15l11 11v21a4 4 0 0 1-4 4H4a4 4 0 0 1-4-4V4a4 4 0 0 1 4-4Z" fill="currentColor" /><path d="M19 0l11 11h-8a3 3 0 0 1-3-3V0Z" fill="#fff" opacity=".4" />
    {k === 'xlsx' ? <path d="M8 17h14v11H8zM8 22.5h14M15 17v11" fill="none" stroke="#fff" strokeWidth="1.8" /> : k === 'docx' ? <path d="M8 18h14M8 23h14M8 28h9" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" /> : <path d="M9 28v-5M15 28V17M21 28v-8" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />}
  </svg>;
}

/** The file's first page, small: the logos, the poster, the title, and how many applications it covers. */
function Preview({ format, cover, donors, n, answers }: { format: Format; cover: Cover | null; donors: Cover['donors']; n: number | null; answers: boolean }) {
  const logos = <div className="rpd-logos"><img src="/studio/brand/afcd-logo.png" alt="" width="640" height="133" />
    {donors.length > 0 && <span>{donors.map((x) => (x.logo ? <img key={x.id} src={x.logo.url} alt="" width={x.logo.w} height={x.logo.h} /> : <b key={x.id}>{x.name}</b>))}</span>}</div>;
  const count = n === null ? '…' : `${n.toLocaleString('en-GB')} ${n === 1 ? 'application' : 'applications'}`;
  if (format === 'xlsx') return <div className="rpd-page rpd-xl">{logos}<h3 dir="auto">{cover?.title ?? ' '}</h3>
    <div className="rpd-grid"><i /><i /><i />{Array.from({ length: 21 }, (_, i) => <span key={i}><em style={{ width: `${[70, 34, 52, 84, 28, 40, 60][i % 7]}%` }} /></span>)}</div>
    <div className="rpd-bars">{[40, 64, 52, 88, 70, 100, 58].map((x, i) => <u key={i} style={{ height: `${x}%` }} />)}</div></div>;
  return <div className="rpd-page">{logos}<hr className="rpd-rule" />
    <div className="rpd-ttl"><small>Applications report</small><h3 dir="auto">{cover?.title ?? ' '}</h3></div>
    {cover?.poster ? <img className="rpd-poster" src={cover.poster.url} alt="" width={cover.poster.w} height={cover.poster.h} /> : <div className="rpd-lines">{[58, 82, 70, 44].map((x) => <i key={x}><em style={{ width: `${x}%` }} /></i>)}</div>}
    <div className="rpd-foot"><b>{count}</b>{answers && <span><Icon n="lock" width={11} height={11} />Private</span>}</div></div>;
}
