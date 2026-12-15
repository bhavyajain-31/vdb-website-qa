// Builds the "report is ready" email from reports/latest/results.json.
// Writes reports/email/body.html and reports/email/subject.txt; puts the CSVs and a self-contained
// dashboard.html (screenshots embedded, when small enough) in reports/email/attach/. Sent by the "Email the report" step in qa.yml.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] ?? 'reports/latest';
const outDir = process.argv[3] ?? 'reports/email';
const appUrl = process.env.APP_URL ?? 'https://vdb-website-check.streamlit.app/';
const runUrl = process.env.RUN_URL ?? '';
const trigger = process.env.TRIGGER === 'schedule' ? 'Scheduled run' : 'Manual run';
const MAX_ATTACH = 18 * 1024 * 1024; // stay well under Gmail's 25 MB limit

const attachDir = path.join(outDir, 'attach');
fs.mkdirSync(attachDir, { recursive: true });
for (const f of ['daily-tracker-results.csv', 'deeplinks.csv', 'e2e-results.csv', 'e2e-picks.csv']) {
  if (fs.existsSync(path.join(dir, f))) fs.copyFileSync(path.join(dir, f), path.join(attachDir, f));
}
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const when = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST';

let res: any = null;
try { res = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8')); } catch { /* no report */ }

const row = (k: string, v: unknown, bad = false) =>
  `<tr><td style="padding:4px 16px 4px 0;color:#555">${esc(k)}</td><td style="padding:4px 0;font-weight:600;${bad && Number(v) > 0 ? 'color:#C0392B' : ''}">${esc(v)}</td></tr>`;

let subject: string;
let body: string;
if (!res) {
  subject = `VDB Website QA: run finished without a report (${when})`;
  body = `<p>The ${trigger.toLowerCase()} finished but did not produce a report. The tool may have stopped early.</p>`;
} else {
  const s = res.summary ?? {};
  const cases = (res.tracker?.cases ?? []).filter((c: any) => c.status !== 'SKIPPED');
  const n = (...k: string[]) => cases.filter((c: any) => k.includes(c.status)).length;
  const failedCases = cases.filter((c: any) => c.status === 'FAIL');
  const e2e = (res.e2e?.cases ?? []).filter((c: any) => c.status !== 'SKIPPED');
  const e2eFailed = e2e.filter((c: any) => c.status === 'FAIL');
  const linkFails = Number(s.fail ?? 0);
  const totalFails = (res.view === 'tracker' ? 0 : linkFails) + failedCases.length + e2eFailed.length;
  subject = `VDB Website QA: ${totalFails ? `${totalFails} failure${totalFails > 1 ? 's' : ''}` : 'all passed'} (${when})`;

  let rows = '';
  if (res.view !== 'tracker') {
    rows += row('Links checked', s.total ?? 0) + row('Passed', (s.pass ?? 0) + (s.warn ?? 0)) + row('Failed', linkFails, true)
      + row("Couldn't verify", s.blocked ?? 0) + row('Not run yet', s.pending ?? 0) + row('Broken images', s.images?.failed ?? 0, true)
      + row('Critical problems', s.critical ?? 0, true) + row('Slow pages', s.performance ?? 0);
  }
  if (cases.length) {
    rows += row('Test cases run', cases.length) + row('Test cases passed', n('PASS', 'WARN'))
      + row('Test cases failed', failedCases.length, true) + row("Test cases couldn't verify", n('BLOCKED'));
  }
  const failList = failedCases.length
    ? `<h3 style="margin:20px 0 6px">Failed test cases</h3><ul style="padding-left:18px;margin:0">${failedCases.map((c: any) =>
        `<li style="margin-bottom:4px"><b>${esc(c.id)}</b> ${esc(c.title)}${c.reasons?.length ? `<br><span style="color:#555">${esc(c.reasons[0])}</span>` : ''}</li>`).join('')}</ul>`
    : '';
  if (e2e.length) {
    const n2 = (...k: string[]) => e2e.filter((c: any) => k.includes(c.status)).length;
    rows += row('E2E cases run', e2e.length) + row('E2E passed', n2('PASS', 'WARN')) + row('E2E failed', e2eFailed.length, true) + row("E2E couldn't verify", n2('BLOCKED'));
  }
  const e2eList = e2eFailed.length
    ? `<h3 style="margin:20px 0 6px">Failed E2E test cases</h3><ul style="padding-left:18px;margin:0">${e2eFailed.map((c: any) =>
        `<li style="margin-bottom:4px"><b>${esc(c.id)}</b> ${esc(c.title)} <span style="color:#555">(${esc(c.priority)})</span>${c.reasons?.length ? `<br><span style="color:#555">${esc(c.reasons[0])}</span>` : ''}</li>`).join('')}</ul>`
    : '';
  body = `<table style="border-collapse:collapse">${rows}</table>${failList}${e2eList}`;
}

const attached = (() => {
  const html = path.join(dir, 'dashboard.html');
  if (!fs.existsSync(html)) return false;
  const out = fs.readFileSync(html, 'utf8').replace(/screenshots\/[A-Za-z0-9_.-]+\.jpg/g, m => {
    try { return 'data:image/jpeg;base64,' + fs.readFileSync(path.join(dir, m)).toString('base64'); } catch { return m; }
  });
  if (Buffer.byteLength(out) > MAX_ATTACH) return false;
  fs.writeFileSync(path.join(attachDir, 'dashboard.html'), out);
  return true;
})();

const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#020001;max-width:640px">
<h2 style="color:#804195;margin:0 0 4px">VDB Website QA report</h2>
<p style="margin:0 0 16px;color:#555">${trigger} · ${esc(when)}</p>
${body}
<p style="margin:24px 0 8px"><a href="${esc(appUrl)}" style="background:#804195;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Open the full report</a></p>
<p style="color:#555;font-size:12px">${attached ? 'The dashboard is attached (open it in a browser). ' : 'The dashboard was too large to attach; open it from the link above. '}${runUrl ? `<a href="${esc(runUrl)}">GitHub run log</a>` : ''}</p>
</div>`;

fs.writeFileSync(path.join(outDir, 'body.html'), html);
fs.writeFileSync(path.join(outDir, 'subject.txt'), subject);
console.log(`Email ready: "${subject}"${attached ? ' (dashboard attached)' : ''}`);
