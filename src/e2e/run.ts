// Phase 3: Demo Store E2E test cases (RC, BR, BS, ND, LG, GS, CF, XC: 70 cases from the E2E sheet).
// Each run picks ring settings (from the 4 vendors), diamonds, lab-grown diamonds and gemstones at random,
// never repeating one within 7 days. Shopper flows end at the cart; XC-01 opens checkout and stops there (no order).
// Usage: npx tsx src/e2e/run.ts   (options: --only <regex on case IDs>, --full-matrix, --no-matrix, --out <dir>, --state <file>, --headed)
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { launch } from '../browser.js';
import { configureGate } from '../throttle.js';
import { writeReports } from '../report.js';
import type { RunReport } from '../types.js';
import { PERF } from '../journeys/harness.js';
import type { CaseResult, JourneyReport } from '../journeys/types.js';
import { E2E } from './catalog.js';
import { E2ESuite } from './common.js';
import { Picks } from './picks.js';
import { RING_GROUPS, ringJourneys, ringLists, ringSize, ringStoneFirst } from './ring.js';
import { BRAND_GROUPS, brandCounts, brandJourneys, brandStyleMatrix, brandStyleRotation } from './brands.js';
import { DIAMOND_GROUPS, labGrown, naturalFilters, naturalResults } from './diamonds.js';
import { GEM_GROUPS, gemstones } from './gems.js';
import { CONFIG_GROUPS, configurator } from './configurator.js';
import { CROSS_GROUPS, crossCart, crossChecks, crossMobile, xc03 } from './cross.js';

const STATUS: Record<string, string> = { PASS: 'Passed', WARN: 'Passed with warnings', FAIL: 'Failed', BLOCKED: "Couldn't verify", SKIPPED: 'Skipped', PENDING: 'Not run' };
const csvCell = (v: string) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
const ist = (iso: string) => { const d = new Date(new Date(iso).getTime() + 330 * 60_000); return d.toISOString().slice(0, 16).replace('T', ' ') + ' IST'; };

export const e2eFile = (stateFile: string) => path.join(path.dirname(stateFile), 'e2e.json');

function e2eCsv(jr: JourneyReport) {
  const head = ['Test ID', 'App', 'Test case', 'Tag', 'Severity if failed', 'Steps', 'Pass when', 'Fail if', 'Result', 'What happened', 'Reason', 'Known issue / ticket', 'Tested at', 'Screenshot'];
  const rows = E2E.map(t => {
    const r = jr.cases.find(x => x.id === t.id);
    return [t.id, t.area, t.title, t.tag, t.priority, t.steps, t.expected, t.failIf, STATUS[r?.status ?? 'PENDING'], r?.actual ?? '', (r?.reasons ?? []).join(' | '), t.known, r?.testedAt ? ist(r.testedAt) : '', r?.screenshot ?? ''];
  });
  return [head, ...rows].map(r => r.map(c => csvCell(String(c ?? ''))).join(',')).join('\n') + '\n';
}

function picksCsv(p: Picks) {
  const head = ['Kind', 'Stock #', 'Brand', 'Name', 'Test case', 'Picked at'];
  return [head, ...p.thisRun.map(e => [e.kind, e.id, e.brand ?? '', e.label ?? '', e.caseId, ist(e.at)])].map(r => r.map(c => csvCell(String(c))).join(',')).join('\n') + '\n';
}

/** BS-02 (46 products) runs once a week: on Sunday's first run (IST), or when asked with --full-matrix. */
function matrixToday(args: string[]) {
  if (args.includes('--no-matrix')) return false;
  if (args.includes('--full-matrix') || process.env.E2E_FULL_MATRIX === '1') return true;
  const now = new Date(Date.now() + 330 * 60_000);
  return now.getUTCDay() === 0 && now.getUTCHours() < 14;
}

async function main() {
  const own = ['--full-matrix', '--no-matrix'];
  const args = process.argv.slice(2);
  const cfg = loadConfig(args.filter(a => !own.includes(a)));
  configureGate(cfg);
  const t0 = Date.now();
  const startedAt = new Date().toISOString();
  const suite = new E2ESuite(cfg);
  const picks = new Picks(cfg);
  const matrix = matrixToday(args);
  const browser = await launch(cfg);
  console.log(`Phase 3 (E2E): 70 cases. Run ${picks.runNumber + 1}, brand-style slot ${picks.slot}. Full brand-style matrix (BS-02): ${matrix ? 'yes' : 'no (weekly, Sunday morning)'}.`);
  const groups = [
    { name: 'Brand style rotation (8 products)', ids: BRAND_GROUPS.rotation, run: () => brandStyleRotation(browser, cfg, suite, picks) },
    { name: 'Ring Creator: get started, setting first, back, price, change', ids: RING_GROUPS.journeys, run: () => ringJourneys(browser, cfg, suite, picks) },
    { name: 'Brands: full journeys', ids: BRAND_GROUPS.journeys, run: () => brandJourneys(browser, cfg, suite, picks) },
    { name: 'Ring Creator: stone first', ids: RING_GROUPS.stoneFirst, run: () => ringStoneFirst(browser, cfg, suite, picks) },
    { name: 'Natural diamonds: form and filters', ids: DIAMOND_GROUPS.filters, run: () => naturalFilters(browser, cfg, suite, picks) },
    { name: 'Natural diamonds: results, detail, cart', ids: DIAMOND_GROUPS.results, run: () => naturalResults(browser, cfg, suite, picks) },
    { name: 'Lab-grown diamonds', ids: DIAMOND_GROUPS.lab, run: () => labGrown(browser, cfg, suite, picks) },
    { name: 'Gemstones', ids: GEM_GROUPS.all, run: () => gemstones(browser, cfg, suite, picks) },
    { name: 'Jewelry configurator', ids: CONFIG_GROUPS.all, run: () => configurator(browser, cfg, suite, picks) },
    { name: 'Ring Creator: shapes, filters, pagination', ids: RING_GROUPS.lists, run: () => ringLists(browser, cfg, suite, picks) },
    { name: 'Ring Creator: ring size', ids: RING_GROUPS.size, run: () => ringSize(browser, cfg, suite, picks) },
    { name: 'Brands: counts and empty style', ids: BRAND_GROUPS.counts, run: () => brandCounts(browser, cfg, suite, picks) },
    { name: 'Cross-cutting: deeplinks, speed, media', ids: CROSS_GROUPS.checks, run: () => crossChecks(browser, cfg, suite, picks) },
    { name: 'Cross-cutting: phone screen', ids: CROSS_GROUPS.mobile, run: () => crossMobile(browser, cfg, suite, picks) },
    { name: 'Cross-cutting: cart to checkout', ids: CROSS_GROUPS.cart, run: () => crossCart(browser, cfg, suite, picks) },
    { name: 'Brand style full matrix (46 products)', ids: BRAND_GROUPS.matrix, run: () => brandStyleMatrix(browser, cfg, suite, picks, matrix) },
  ].filter(g => !cfg.only || g.ids.some(id => cfg.only!.test(id)));
  const parallel = Math.max(1, Math.min(3, cfg.concurrency)); // 3 at a time: the store answers "too many requests" above that
  console.log(`${groups.length} groups, ${parallel} at a time`);
  try {
    const queue = [...groups];
    await Promise.all(Array.from({ length: parallel }, async () => {
      for (let g = queue.shift(); g; g = queue.shift()) {
        console.log(`[${g.name}]`);
        try { await g.run(); } catch (e) { console.error(`  group stopped: ${(e as Error).message.split('\n')[0]}`); }
        suite.markNotRun(g.ids, 'The test group stopped before reaching this case');
      }
    }));
  } finally { await browser.close().catch(() => {}); }
  // XC-03 sums up the store's own errors seen during the smoke cases of this run
  if (!cfg.only || cfg.only.test('XC-03')) await xc03(suite);
  picks.finishRun();

  // results: this run's cases, plus the previous result for cases not run this time (--only)
  let prev: JourneyReport | undefined;
  try { prev = JSON.parse(fs.readFileSync(e2eFile(cfg.stateFile), 'utf8')); } catch { /* first run */ }
  const cases = E2E.map(t => suite.results.get(t.id) ?? prev?.cases.find(r => r.id === t.id)).filter(Boolean) as CaseResult[];
  const jr: JourneyReport = { phase: 'E2E test cases', startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - t0, cases, pages: PERF };
  fs.mkdirSync(path.dirname(e2eFile(cfg.stateFile)), { recursive: true });
  fs.writeFileSync(e2eFile(cfg.stateFile), JSON.stringify(jr, null, 1));

  // one main report: add the E2E tab to this run's report (link check + daily test cases) when it is in the same folder
  const resFile = path.join(cfg.outDir, 'results.json');
  let report: RunReport | undefined;
  try {
    const st = fs.statSync(resFile);
    if (Date.now() - st.mtimeMs < 4 * 3600_000) { const { summary: _s, ...r } = JSON.parse(fs.readFileSync(resFile, 'utf8')); void _s; report = r as RunReport; }
  } catch { /* none */ }
  if (report) console.log('Adding the E2E test cases to the report of this run (one main report).');
  report = report ? { ...report, e2e: jr } : { baseUrl: cfg.baseUrl, cycleId: '–', runId: startedAt, startedAt, finishedAt: jr.finishedAt, durationMs: jr.durationMs, config: {}, runs: [], links: [], placements: [], deadClickables: [], scenarios: [], homePerf: [], homeImages: [], view: 'tracker', e2e: jr };
  const out = writeReports(report, cfg);
  fs.writeFileSync(path.join(cfg.outDir, 'e2e-results.csv'), '﻿' + e2eCsv(jr));
  fs.writeFileSync(path.join(cfg.outDir, 'e2e-picks.csv'), '﻿' + picksCsv(picks));
  fs.writeFileSync(path.join(cfg.outDir, 'e2e-results.json'), JSON.stringify(jr, null, 1));

  const ran = cases.filter(c => c.status !== 'SKIPPED');
  const by = (s: string) => ran.filter(r => r.status === s).length;
  console.log(`\nFinished in ${((Date.now() - t0) / 60000).toFixed(1)} min. Pass ${by('PASS') + by('WARN')} · Fail ${by('FAIL')} · Couldn't verify ${by('BLOCKED')} · Skipped ${cases.length - ran.length}`);
  console.log(`Picked this run: ${picks.thisRun.length} items (e2e-picks.csv). Dashboard: ${out.html} (tab "E2E tests"); results CSV: ${path.join(cfg.outDir, 'e2e-results.csv')}`);
  process.exitCode = by('FAIL') ? 1 : 0;
}

if (process.argv[1] && /e2e[\\/]run\.ts$/.test(process.argv[1])) main().catch(e => { console.error(e); process.exit(2); });
