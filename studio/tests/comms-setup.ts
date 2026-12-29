// A call with people in every group, a fake sender and a fake mailbox: no real email is ever sent or read.
import { eq } from 'drizzle-orm';
import { makeApp, addUser, client } from './helpers.ts';
import * as T from '../src/server/db/schema.ts';
import { saveMailSettings, setSender, type SendInput } from '../src/server/modules/inbox/mail.ts';
import { headerMap, saveMailbox, setFetcher, type Head } from '../src/server/modules/inbox/mailbox.ts';

export const HOUR = 3600_000, DAY = 24 * HOUR;
export type Mail = { from: string; name?: string; subject?: string; text?: string; id?: string; replyTo?: string; refs?: string[]; date?: Date; headers?: Record<string, string>; raw?: string };
export const mime = (m: Mail, id: string) => m.raw ?? [`From: "${m.name ?? 'Someone'}" <${m.from}>`, 'To: team@example.org', `Subject: ${m.subject ?? 'Hello'}`, `Message-ID: ${id}`, `Date: ${(m.date ?? new Date()).toUTCString()}`, ...(m.replyTo ? [`In-Reply-To: ${m.replyTo}`] : []),
  ...(m.refs ? [`References: ${m.refs.join(' ')}`] : []), ...Object.entries(m.headers ?? {}).map(([k, v]) => `${k}: ${v}`), 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', m.text ?? 'Hello'].join('\r\n');

export async function setUp() {
  const sent: (SendInput & { id: string })[] = [], box: { uid: number; id: string; mail: Mail }[] = [], opened: number[] = [], state = { fail: 0 };
  setSender(async (_s, m) => { if (state.fail > 0) { state.fail--; throw new Error('421 try again later'); } const id = `<out-${sent.length + 1}@example.org>`; sent.push({ ...m, id }); return { messageId: id }; });
  setFetcher(async (_a, job) => {
    if (job.probe) return { uidValidity: '7', lastUid: box.length };
    for (const x of box.filter((y) => y.uid > job.lastUid)) {
      const raw = mime(x.mail, x.id), h = headerMap(raw.split('\r\n\r\n')[0]);
      const head: Head = { uid: x.uid, messageId: x.id, fromName: x.mail.name ?? 'Someone', from: x.mail.from.toLowerCase(), subject: x.mail.subject ?? 'Hello', date: x.mail.date ?? new Date(), inReplyTo: x.mail.replyTo ?? '', references: x.mail.refs ?? [], size: raw.length, headers: h };
      if (await job.want(head)) { opened.push(x.uid); await job.take(head, Buffer.from(raw)); }
      job.done(x.uid);
    }
    return { uidValidity: '7', lastUid: box.length };
  });
  const h = await makeApp(), db = h.db, cfg = h.cfg;
  for (const [e, r] of [['mgr@afcd.test', 'application_manager'], ['mgr2@afcd.test', 'application_manager'], ['ar@afcd.test', 'application_reviewer'], ['boss@afcd.test', 'super_admin']] as const) await addUser(db, e, r);
  const [u] = await db.select().from(T.users).where(eq(T.users.email, 'boss@afcd.test')), me = { id: u.id, email: u.email };
  await saveMailSettings(db, cfg, me, { enabled: true, host: 'smtp.example.org', port: 587, security: 'starttls', user: '', fromName: 'AFCD', fromEmail: 'team@example.org', replyTo: '' });
  const [c] = await db.insert(T.applyCalls).values({ reference: 'AFCD-T-1', slug: 'lab', title: 'Sample Lab', summary: 's', description: 'd', contactEmail: 'team@example.org', privacyNotice: 'p', status: 'completed', receiptEnabled: false }).returning();
  const [f] = await db.insert(T.applyForms).values({ callId: c.id, definition: { version: 1, pages: [] } } as never).returning();
  const [v] = await db.insert(T.applyFormVersions).values({ formId: f.id, sha256: 'x', callId: c.id, number: 1, definition: { version: 1, pages: [] } } as never).returning();
  let n = 0;
  /** `told`: the decision was approved and its email went out that long ago; 'approved': approved, nobody told yet. */
  const person = async (name: string, status: string, o: { lang?: string; email?: string; told?: number | 'approved'; team?: { key: string; name: string; email: string }[]; ago?: number } = {}) => {
    n++;
    const [s] = await db.insert(T.applySubmissions).values({ callId: c.id, versionId: v.id, reference: `AFCD-T-1-${n}`, idempotencyKey: `comms-${n}-0123456789`, lang: o.lang ?? 'en', answers: {}, applicantName: name, applicantEmail: o.email ?? `${name.toLowerCase().split(' ')[0]}@example.org`, status: status as never,
      eligibilityAuto: { result: 'not_assessed', reasons: [], rules: [], formVersion: 1 } as never, team: (o.team ?? []).map((m) => ({ phone: '', age: '', source: 'form', ...m })) as never, submittedAt: new Date(Date.now() - (o.ago ?? 40 * DAY)) }).returning();
    if (o.told !== undefined) await db.insert(T.applyDecisions).values({ submissionId: s.id, callId: c.id, outcome: status as never, reason: 'r', status: 'approved', notifiedAt: o.told === 'approved' ? null : new Date(Date.now() - o.told), decidedAt: new Date(Date.now() - 20 * DAY) });
    return s;
  };
  const mgr = await client(h.app, 'mgr@afcd.test'), base = `/apply/calls/${c.id}/comms`;
  const connect = () => saveMailbox(db, cfg, me, { enabled: true, host: 'imap.example.org', port: 993, user: 'team@example.org', password: 'made-up-for-tests', folder: 'INBOX', days: 0 });
  const receive = (mail: Mail) => { const uid = box.length + 1, id = mail.id ?? `<in-${uid}@mail.example>`; box.push({ uid, id, mail }); return id; };
  const stop = async () => { setSender(null); setFetcher(null); await h.close(); };
  const text = (o: { subject?: string; body?: string } = {}) => ({ en: { subject: o.subject ?? 'News about {{call_title}}', body: o.body ?? 'Dear {{applicant_name}},\n\nThis is a message.' } });
  return { ...h, call: c, person, mgr, base, sent, box, opened, state, connect, receive, stop, text, me };
}
