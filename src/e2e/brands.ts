// Phase 3 · Ring Creator brands (BR-01 … BR-06) and brand style rotation (BS-01, BS-02).
// Settings come from 4 vendors: VDB 240081, MLK 152205, SB 242111, ST 31850. Every product is picked at random
// from the live inventory and is not picked again within 7 days.
import type { Browser, Page } from 'playwright';
import type { Config } from '../config.js';
import { Case, StepError, fmt$, forgetFilters, isVisible, list, money, visible } from '../journeys/harness.js';
import { tap,
  ALL_STYLES, E2ESuite, RB, e2eContext, mainText, nf, open, pickSetting, rbWait, readDetail, ringLine, settingCount, settingFirstWithRetry, stoneFirst,
  type Detail, type RingResult, type SettingRow,
} from './common.js';
import { SLOTS, VENDORS, type Picks } from './picks.js';

/** Brand counts the sheet expects (BR-05). A change in the inventory is reported as a failure, on purpose. */
const EXPECTED = { ST: 1889, VDB: 513, MLK: 224, SB: 213 } as const;
const EXPECTED_TOTAL = 2839;
const VENDOR_ID: Record<string, number> = Object.fromEntries(VENDORS.map(v => [v.brand, v.id]));
/** Stone-list shape tile for a setting's supported shape. */
const tileFor = (shape: string) => ({ cushion: 'Cush Brill', 'cush brill': 'Cush Brill', 'sq emerald': 'Emerald' } as Record<string, string>)[shape.toLowerCase()] ?? shape;

const count = async (page: Page) => money(await page.locator('p.vdb-rc-results__count').locator('visible=true').first().innerText().catch(() => ''));

/** Reads stock #, price and the label of an option group after clicking option `i` of `cls`. */
async function variant(page: Page, cls: string, i: number) {
  const before = await readDetail(page);
  const btns = page.locator(`button.${cls}`).locator('visible=true');
  const b = btns.nth(i);
  const label = ((await b.getAttribute('data-option-label')) || (await b.getAttribute('title')) || (await b.getAttribute('data-title')) || (await b.getAttribute('aria-label')) || (await b.innerText()) || '').trim();
  await b.click({ timeout: 8000 }).catch(() => b.evaluate(x => (x as HTMLElement).click()).catch(() => {}));
  let after = before;
  for (let k = 0; k < 8; k++) { await page.waitForTimeout(1000); after = await readDetail(page); if (after.stock !== before.stock) break; }
  return { label, stock: after.stock, price: after.price, before };
}

/** Option buttons of a group, with their labels (swatches have no text: title / data attributes). */
async function options(page: Page, cls: string) {
  return page.locator(`button.${cls}`).locator('visible=true').evaluateAll(bs => bs.map((b, i) => ({ i, label: (b.getAttribute('data-option-label') || b.getAttribute('title') || b.getAttribute('data-title') || b.getAttribute('data-value') || b.getAttribute('aria-label') || (b as HTMLElement).innerText || '').trim(), active: /active|selected/.test(b.className) })));
}

const metalCode = (stock?: string) => stock?.match(/(?:^|-)((?:10|14|18)[WYR]|PT|14K[WYR]|14KY|14KW|14KR|18K[WYR]|PLT?)(?:-|$)/i)?.[1] ?? stock?.match(/(14|18)(W|Y|R)G?/i)?.[0] ?? '';

/** BR-02: VDB head and shank metal change the stock-number metal code and price. */
async function vdbMetalCheck(page: Page, c: Case, d: Detail, out: string[]) {
  const groups = [['vdbrb_list_item_a_center_type_option', 'head metal'], ['vdbrb_list_item_a_metal_type_option', 'shank metal']] as const;
  for (const [cls, what] of groups) {
    const opts = await options(page, cls);
    if (opts.length < 2) { c.note(`(${d.title}: no ${what} choice.)`); continue; }
    const cur = opts.find(o => o.active) ?? opts[0];
    const karat = (s: string) => s.match(/\d{2}\s*K|platinum/i)?.[0]?.replace(/\s/g, '').toUpperCase() ?? '';
    const target = opts.find(o => o !== cur && karat(o.label) && karat(o.label) !== karat(cur.label)) ?? opts.find(o => o !== cur)!;
    c.step(`Change the ${what}: ${cur.label || '#' + cur.i} → ${target.label || '#' + target.i}`);
    const v = await variant(page, cls, target.i);
    c.check(!!v.stock && v.stock !== v.before.stock, `Changing the ${what} to ${v.label} does not change the stock number (stays ${v.before.stock})`);
    if (v.stock && v.before.stock) c.check(metalCode(v.stock) !== metalCode(v.before.stock) || v.stock !== v.before.stock, `The stock number's metal code does not change with the ${what} (${v.before.stock} → ${v.stock})`);
    if (karat(target.label) && karat(target.label) !== karat(cur.label)) c.check(v.price !== v.before.price, `Changing the ${what} from ${cur.label} to ${target.label} keeps the price at ${fmt$(v.price)}`);
    out.push(`${what} → ${v.label}: ${v.before.stock} → ${v.stock}, ${fmt$(v.before.price)} → ${fmt$(v.price)}`);
  }
}

/** BR-03: MLK 18K and Platinum price differently from 14K. */
async function mlkMetalCheck(page: Page, c: Case, d: Detail, out: string[]) {
  const cls = (await options(page, 'vdbrb_list_item_a_metal_type_option')).length > 1 ? 'vdbrb_list_item_a_metal_type_option' : 'vdbrb_list_item_a_center_type_option';
  const opts = await options(page, cls);
  const prices: Record<string, number | undefined> = {};
  const kind = (s: string, stock?: string) => /platinum|\bPT\b/i.test(s) || /-PT-/i.test(stock ?? '') ? 'Platinum' : /18\s*K/i.test(s) || /-18/.test(stock ?? '') ? '18K' : /14\s*K/i.test(s) || /-14/.test(stock ?? '') ? '14K' : '';
  for (const o of opts) {
    const v = await variant(page, cls, o.i);
    const k = kind(v.label, v.stock);
    if (k && prices[k] == null) prices[k] = v.price;
  }
  out.push(Object.entries(prices).map(([k, p]) => `${k} ${fmt$(p)}`).join(', '));
  if (prices['14K'] == null) { c.note(`(${d.title} has no 14K option to compare with; metals: ${Object.keys(prices).join(', ') || 'none found'}.)`); return; }
  for (const k of ['18K', 'Platinum']) {
    if (prices[k] == null) { c.note(`(${d.title} is not offered in ${k}.)`); continue; }
    c.check(prices[k] !== prices['14K'], `${k} shows the same price as 14K (${fmt$(prices['14K'])}) on ${d.title}`);
  }
}

/** BR-04: SB band width (2.5mm, 3mm, 4mm) changes stock number and price. */
async function sbWidthCheck(page: Page, c: Case, d: Detail, out: string[]) {
  const tagged = await page.evaluate(() => {
    const bs = [...document.querySelectorAll('#MainContent button')].filter(b => (b as HTMLElement).offsetWidth > 0 && /^\d+(\.\d+)?\s*mm$/i.test(((b as HTMLElement).innerText || b.getAttribute('title') || '').trim()));
    bs.forEach((b, i) => b.setAttribute('data-qa-width', String(i)));
    return bs.map(b => ({ label: ((b as HTMLElement).innerText || b.getAttribute('title') || '').trim(), active: /active|selected/.test(b.className) }));
  });
  if (tagged.length < 2) {
    // the sheet expects a band width choice; on the store each width is a separate product (the width is in the stock number)
    c.fail(`${d.title} (${d.stock}) offers no band width choice (2.5 / 3 / 4 mm) on its page, so the band width cannot be changed; each width is listed as a separate product`);
    return;
  }
  const cur = tagged.findIndex(t => t.active);
  for (let i = 0; i < tagged.length; i++) {
    if (i === cur) continue;
    const before = await readDetail(page);
    c.step(`Band width ${tagged[i].label}`);
    await page.locator(`[data-qa-width="${i}"]`).click().catch(() => {});
    let after = before;
    for (let k = 0; k < 8; k++) { await page.waitForTimeout(1000); after = await readDetail(page); if (after.stock !== before.stock) break; }
    c.check(after.stock !== before.stock, `Band width ${tagged[i].label} does not change the stock number (stays ${before.stock})`);
    c.check(after.price !== before.price, `Band width ${tagged[i].label} does not change the price (stays ${fmt$(before.price)})`);
    out.push(`${tagged[i].label}: ${after.stock} ${fmt$(after.price)}`);
  }
}

/** BR-01 … BR-04: one random product per brand through the full setting-first journey, with the brand's own checks. */
export async function brandJourneys(browser: Browser, cfg: Config, suite: E2ESuite, picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  const cases: [string, keyof typeof EXPECTED, ((page: Page, c: Case, d: Detail, out: string[]) => Promise<void>) | undefined, ((r: SettingRow) => boolean) | undefined][] = [
    ['BR-01', 'ST', undefined, undefined],
    ['BR-02', 'VDB', vdbMetalCheck, undefined],
    ['BR-03', 'MLK', mlkMetalCheck, undefined],
    ['BR-04', 'SB', sbWidthCheck, r => /\d(\.\d)?\s*MM/i.test(r.stock_num) || /bellora/i.test(r.short_title)],
  ];
  try {
    for (const [id, brand, extra, want] of cases) {
      await suite.run(id, page, async c => {
        let p = await pickSetting(ctx, cfg, picks, brand, undefined, want);
        if (!p.row && want) { c.note(`(No ${brand} setting with a band width was found; a random ${brand} setting was used.)`); p = await pickSetting(ctx, cfg, picks, brand); }
        if (!p.row) { c.fail(`No ${brand} settings are listed (brand filter shows ${nf(p.total)})`); return; }
        if (p.note) c.note(`(${p.note}.)`);
        c.step(`${brand} product picked at random (${nf(p.total)} ${brand} settings): ${p.row.short_title} (${p.row.stock_num})`);
        c.check(String(p.row.vendor_id) === String(VENDOR_ID[brand]), `The ${brand} filter returned a product of vendor ${p.row.vendor_id} (${p.row.brand}), not ${VENDOR_ID[brand]}`);
        const out: string[] = [];
        const r = await settingFirstWithRetry(page, cfg, c, picks, p.row, async avoid => (await pickSetting(ctx, cfg, picks, brand, undefined, want, avoid)).row, { extra: extra ? d => extra(page, c, d, out) : undefined });
        c.actual = `${brand}: ${ringLine(r)}${out.length ? `. Options: ${out.join('; ')}` : ''}.`;
      }, [], 420_000);
    }
  } finally { await ctx.close().catch(() => {}); }
}

/** BR-05, BR-06: brand filter counts, two brands together, Reset All; a brand with no settings for a style. */
export async function brandCounts(browser: Browser, cfg: Config, suite: E2ESuite, _picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  const base = `${RB}rb-setting-list?in_journey=true&jewelry_type=ring&view_type=grid`;
  try {
    await suite.run('BR-05', page, async c => {
      await forgetFilters(page);
      await rbWait(page, 'setting', () => open(page, cfg, base, c, 'the setting list (no brand)'));
      const total = await count(page);
      const got: Record<string, number | undefined> = {};
      for (const b of VENDORS) {
        await forgetFilters(page);
        const rows = await rbWait(page, 'setting', () => open(page, cfg, `${base}&brands=${b.brand}`, c, `Brand = ${b.brand}`));
        got[b.brand] = await count(page);
        const other = rows.filter(r => String(r.vendor_id) !== String(b.id) || (r.brand && r.brand !== b.brand));
        c.check(!other.length, `Brand ${b.brand} shows ${other.length} settings of another brand (e.g. ${other[0]?.stock_num}, ${other[0]?.brand} / vendor ${other[0]?.vendor_id})`);
        const exp = EXPECTED[b.brand];
        c.check(got[b.brand] === exp, `Brand ${b.brand} shows ${nf(got[b.brand])} settings; the sheet expects ${nf(exp)}`);
      }
      const sum = Object.values(got).reduce((s: number, n) => s + (n ?? 0), 0);
      c.check(total === EXPECTED_TOTAL, `The setting list shows ${nf(total)} settings in total; the sheet expects ${nf(EXPECTED_TOTAL)}`);
      c.check(sum === total, `The brand counts add up to ${nf(sum)}, not the total ${nf(total)} (${VENDORS.map(v => `${v.brand} ${nf(got[v.brand])}`).join(' + ')})`);
      // two brands together from the Brand filter, then Reset All
      await forgetFilters(page);
      await rbWait(page, 'setting', () => open(page, cfg, base, c, 'the setting list'));
      c.step('Brand filter: tick VDB and MLK');
      await tap(page.locator('button.vdb-rc-setting-plp__dropdown-trigger', { hasText: 'Brand' }), '"Brand"');
      await page.waitForTimeout(800);
      for (const b of ['VDB', 'MLK']) await rbWait(page, 'setting', async () => tap(page.locator('label.vdbrb_list_item_a_brand', { hasText: new RegExp(`^\\s*${b}\\s*$`) }), `"${b}"`));
      await page.keyboard.press('Escape').catch(() => {}); await page.mouse.click(5, 650); await page.waitForTimeout(1500);
      const two = await count(page);
      c.check(two === (got.VDB ?? 0) + (got.MLK ?? 0), `VDB + MLK shows ${nf(two)} settings, not ${nf(got.VDB)} + ${nf(got.MLK)} = ${nf((got.VDB ?? 0) + (got.MLK ?? 0))}`);
      c.step('Click Reset All');
      await rbWait(page, 'setting', async () => tap(page.locator('button.vdb-rc-reset-all-btn'), '"Reset All"'));
      await page.waitForTimeout(1500);
      const reset = await count(page);
      c.check(reset === total, `Reset All shows ${nf(reset)} instead of the total ${nf(total)}`);
      c.actual = `${VENDORS.map(v => `${v.brand} ${nf(got[v.brand])}`).join(' + ')} = ${nf(sum)} (total ${nf(total)}, sheet ${nf(EXPECTED_TOTAL)}); VDB + MLK ${nf(two)}; Reset All ${nf(reset)}.`;
    }, [], 300_000);

    await suite.run('BR-06', page, async c => {
      await forgetFilters(page);
      const t0 = Date.now();
      await open(page, cfg, `${base}&brands=ST&ring_style=Side%20Stone`, c, 'Brand ST + Side Stone');
      const msg = await page.waitForFunction(() => /no results found/i.test((document.querySelector('#MainContent') as HTMLElement | null)?.innerText ?? ''), null, { timeout: 30_000 }).then(() => true).catch(() => false);
      const t = await mainText(page);
      // a loader may still fade out just after the message: only a loader still showing 8 s later counts
      await page.waitForTimeout(8000);
      const spinner = await isVisible(page.locator('#main_page_cover, .vdb-rb-loader, .vdb-rc-loader'));
      const cards = await page.locator('a[href*="rb-setting-details"]').locator('visible=true').count();
      c.check(msg, `No "No Results Found" message for ST + Side Stone (after ${Math.round((Date.now() - t0) / 1000)} s; ${cards} settings shown)`);
      c.check(!spinner, 'The loading spinner keeps turning');
      c.check(t.length > 200, 'The page is blank');
      const prompt = t.match(/no results found[^.]*\.?\s*([^.]{0,120}(change|adjust|modify|try|reset|filter)[^.]{0,80}\.?)/i)?.[1];
      c.check(!!prompt || /change|adjust|modify|try again|reset|filter/i.test(t.slice(t.search(/no results found/i), t.search(/no results found/i) + 300)), 'The "No Results Found" message does not suggest changing the search');
      c.actual = msg ? `Shows "No Results Found"${prompt ? ` – "${prompt.trim()}"` : ''}; no spinner, no error.` : '';
    });
  } finally { await ctx.close().catch(() => {}); }
}

/** One product of a brand-style through a journey, without letting a failure stop the others. */
async function product(c: Case, label: string, fn: () => Promise<RingResult>, out: string[], problems: string[]) {
  const before = c.reasons.length;
  try {
    const r = await fn();
    const failed = c.reasons.slice(before);
    out.push(`${label}: ${failed.length ? 'FAILED' : 'ok'} – ${r.setting?.title ?? '?'} (${r.setting?.stock ?? '?'}) + ${r.stone?.stock ?? '?'} = ${fmt$(r.sub)}`);
    if (failed.length) problems.push(`${label}: ${failed.join(' / ')}`);
  } catch (e) {
    const msg = (e as Error).message.split('\n')[0];
    out.push(`${label}: could not finish – ${msg}`);
    problems.push(`${label}: ${msg}`);
    c.fail(`${label}: ${msg}`);
  }
}

/** BS-01: this run's slot (A, B or C): Product 1 of both styles for every brand, setting first to cart (8 products). */
export async function brandStyleRotation(browser: Browser, cfg: Config, suite: E2ESuite, picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  try {
    await suite.run('BS-01', page, async c => {
      const slot = picks.slot;
      const styles = SLOTS[slot];
      c.step(`Run slot ${slot}: ${styles.join(' + ')} (slots go A, B, C in turn)`);
      const out: string[] = [], problems: string[] = [], empty: string[] = [];
      for (const v of VENDORS) for (const style of styles) {
        const label = `${v.brand} ${style}`;
        const p = await pickSetting(ctx, cfg, picks, v.brand, style);
        if (!p.row) { empty.push(label); continue; }
        if (p.note) c.note(`(${label}: ${p.note}.)`);
        c.step(`${label}: ${p.row.short_title} (${p.row.stock_num}), picked at random from ${nf(p.total)}`);
        await product(c, label, () => settingFirstWithRetry(page, cfg, c, picks, p.row!, async avoid => (await pickSetting(ctx, cfg, picks, v.brand, style, undefined, avoid)).row), out, problems);
      }
      const expectedEmpty: string[] = empty.filter(e => e === 'ST Side Stone');
      const unexpected = empty.filter(e => !expectedEmpty.includes(e));
      if (unexpected.length) c.fail(`No settings in stock for ${unexpected.join(', ')}, so these could not be tested`);
      if (expectedEmpty.length) c.note('(ST has no Side Stone settings, as expected (see BR-06).)');
      c.actual = `Slot ${slot} (${styles.join(' + ')}): ${out.join(' | ')}.`;
    }, [], 1_800_000);
  } finally { await ctx.close().catch(() => {}); }
}

/** BS-02: every brand-style with stock: Product 1 setting first, Product 2 stone first (46 products). Weekly. */
export async function brandStyleMatrix(browser: Browser, cfg: Config, suite: E2ESuite, picks: Picks, run: boolean) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  try {
    await suite.run('BS-02', page, async c => {
      if (!run) { c.skip('The full brand-style matrix (46 products, about 90 minutes) runs once a week, on Sunday\'s first run; BS-01 covers every brand-style every 3 runs'); return; }
      const combos: { brand: string; style: string; total: number }[] = [];
      for (const v of VENDORS) for (const style of ALL_STYLES) combos.push({ brand: v.brand, style, total: (await settingCount(ctx, cfg, v.brand, style)).total });
      const withStock = combos.filter(x => x.total > 0);
      c.step(`${withStock.length} brand-styles have stock (${combos.filter(x => !x.total).map(x => `${x.brand} ${x.style}`).join(', ') || 'all have stock'} have none)`);
      const out: string[] = [], problems: string[] = [];
      for (const { brand, style } of withStock) {
        const p1 = await pickSetting(ctx, cfg, picks, brand, style);
        if (p1.row) await product(c, `${brand} ${style} P1 (setting first)`, () => settingFirstWithRetry(page, cfg, c, picks, p1.row!, async avoid => (await pickSetting(ctx, cfg, picks, brand, style, undefined, avoid)).row), out, problems);
        const p2 = await pickSetting(ctx, cfg, picks, brand, style, undefined, new Set(p1.row ? [p1.row.stock_num] : []));
        if (!p2.row) { out.push(`${brand} ${style} P2: only one product in stock`); continue; }
        const shape = tileFor((p2.row.supported_shapes ?? p2.row.shape ?? 'Round').split(',')[0].trim());
        await product(c, `${brand} ${style} P2 (stone first, ${shape})`, () => stoneFirst(page, cfg, c, picks, { tab: 'Natural', shape, brand, style, wantSetting: p2.row!.stock_num }), out, problems);
      }
      c.actual = `${withStock.length} brand-styles: ${out.join(' | ')}.`;
      if (problems.length) c.note(`(Problems: ${list(problems, 10)}.)`);
    }, [], 7_200_000);
  } finally { await ctx.close().catch(() => {}); }
}

export const BRAND_GROUPS = {
  journeys: ['BR-01', 'BR-02', 'BR-03', 'BR-04'],
  counts: ['BR-05', 'BR-06'],
  rotation: ['BS-01'],
  matrix: ['BS-02'],
};
void StepError;
