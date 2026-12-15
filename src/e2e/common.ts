// Phase 3 shared pieces: the test runner, error watching, link capture, inventory look-ups for random picks,
// and the two full Ring Creator journeys (setting first / stone first) used by RC, BR and BS cases.
import type { Browser, BrowserContext, Locator, Page, Response } from 'playwright';
import type { Config } from '../config.js';
import { Case, Suite, StepError, fmt$, forgetFilters, journeyContext, list, money, must, visible } from '../journeys/harness.js';
import type { CaseDef } from '../journeys/types.js';
import {
  RB, cartJson, checkReview, chooseMetal, chooseSize, headerLinks, isRbList, lineStock, mainText, open, rbRows, readDetail, ringToCart, sameShape, sizeShown, visibleLinks, type Detail,
} from '../journeys/tracker.js';
import { E2E } from './catalog.js';
import { brandOf, type Picks } from './picks.js';

export { headerLinks as headerLinksOf };
export { RB, cartJson, checkReview, chooseMetal, chooseSize, lineStock, mainText, open, rbRows, readDetail, ringToCart, sameShape, sizeShown, visibleLinks };
export type { Detail };

// ------------------------------------------------------------------ test runner

/** Runs Phase 3 cases with the E2E sheet's wording (its IDs overlap Phase 2's, e.g. GS-01, so it looks here first). */
export class E2ESuite extends Suite {
  /** Problems seen while a case ran (console errors from the store's apps, failed app requests). */
  errors: { caseId: string; kind: 'console' | 'page' | 'http'; text: string; url: string }[] = [];
  private current = new WeakMap<Page, string>();
  /** Pages already watched for errors. */
  private watched = new WeakSet<Page>();

  def(id: string): CaseDef {
    const d = E2E.find(x => x.id === id);
    if (!d) return super.def(id);
    return { id: d.id, area: d.area, title: d.title, steps: d.steps, expected: `${d.expected}\nFail if: ${d.failIf}`, priority: d.priority, type: d.tag, pre: d.start, known: d.known };
  }

  async run(id: string, page: Page | null, fn: (c: Case) => Promise<void>, needs: string[] = [], limitMs?: number): Promise<Case> {
    if (page) { this.current.set(page, id); this.watch(page); }
    return super.run(id, page, fn, needs, limitMs);
  }

  /** Records the store's own errors on this page (third-party scripts such as reCAPTCHA or chat widgets are ignored). */
  watch(page: Page) {
    if (this.watched.has(page)) return;
    this.watched.add(page);
    const caseId = () => this.current.get(page) ?? '';
    // the tool blocks analytics / ad hosts to keep runs fast: an app's "Failed to fetch" on a page where the test blocked
    // a request is caused by the test, not the store, so it is not counted
    let blocked = 0;
    page.on('requestfailed', r => { if (/BLOCKED_BY_CLIENT|blockedbyclient/i.test(r.failure()?.errorText ?? '')) blocked++; });
    const testMade = (t: string) => (blocked > 0 && /failed to fetch|networkerror|load failed|net::ERR_BLOCKED/i.test(t))
      // browser notices, not app errors
      || /Permissions policy violation|requestStorageAccess|third-party cookie/i.test(t);
    page.on('console', m => {
      if (m.type() !== 'error' || testMade(m.text())) return;
      const url = m.location()?.url ?? '';
      if (isAppScript(url) || (!url && /vdb|ring ?creator|spjc/i.test(m.text()))) this.errors.push({ caseId: caseId(), kind: 'console', text: m.text().slice(0, 300), url });
    });
    page.on('pageerror', e => {
      const stack = String(e.stack ?? e.message ?? e);
      if (testMade(e.message ?? '')) return;
      if (isAppScript(stack) || /vdb|spjc|ringcreator/i.test(stack)) this.errors.push({ caseId: caseId(), kind: 'page', text: `${(e.message ?? String(e)).slice(0, 200)}${stack.match(/https?:\/\/[^\s)]+/) ? ` (${stack.match(/https?:\/\/[^\s)]+/)![0].slice(0, 120)})` : ''}`, url: page.url() });
    });
    page.on('response', r => {
      if (r.status() >= 400 && isAppApi(r.url())) this.errors.push({ caseId: caseId(), kind: 'http', text: `HTTP ${r.status()}`, url: r.url().slice(0, 200) });
    });
  }
}

/** Scripts of the store's own apps (Ring Creator, VDB search apps, jewelry configurator). */
export const isAppScript = (u: string) => /ringcreator\.io|\/apps\/(ring-creator|vdb-app)|vdbapp\.com\/(apps|cdn\/shop\/t)|spjc|on-forge\.com|app\.vdbapp/i.test(u);
/** The apps' data calls. */
export const isAppApi = (u: string) => /ringcreator\.io\/.*\.php|search-filters\.php|gemstone\.php|on-forge\.com\/api|spjc.*\/api/i.test(u);

/**
 * A browser session for Phase 3: like the tracker's (contact popup hidden), plus link capture:
 * when the store copies a link ("Copy Link", "Share"), the text is kept in window.__qaCopied so the test can open it.
 */
export async function e2eContext(browser: Browser, cfg: Config): Promise<BrowserContext> {
  const ctx = await journeyContext(browser, cfg);
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: cfg.baseUrl }).catch(() => {});
  await ctx.addInitScript(() => {
    const w = window as any;
    try {
      const cb = navigator.clipboard as any;
      if (cb) {
        const orig = cb.writeText?.bind(cb);
        cb.writeText = (t: string) => { w.__qaCopied = t; return orig ? orig(t).catch(() => {}) : Promise.resolve(); };
      }
    } catch { /* ignore */ }
    const ex = document.execCommand?.bind(document);
    if (ex) document.execCommand = (cmd: string, ...rest: any[]) => {
      if (/copy/i.test(cmd)) { const a = document.activeElement as HTMLInputElement | null; w.__qaCopied = (a && 'value' in a && a.value) || String(document.getSelection() ?? ''); }
      return ex(cmd, ...rest);
    };
  });
  return ctx;
}

/** The last link the page copied (Copy Link / Share), or ''. */
export async function copied(page: Page): Promise<string> {
  const t = await page.evaluate(() => (window as any).__qaCopied ?? '').catch(() => '');
  if (t) return String(t);
  return page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
}

/** Clicks like a shopper; if something sits over the button (sticky bar, animation), clicks it directly. A page change counts as done. */
export async function press(page: Page, sel: string, what: string, ms = 20_000) {
  const b = await must(visible(page.locator(sel), ms), `find ${what}`);
  await b.scrollIntoViewIfNeeded().catch(() => {});
  const url0 = page.url();
  try { await b.click({ timeout: 8000, noWaitAfter: true }); return; } catch { /* try a direct click */ }
  if (page.url() !== url0) return;
  try { await b.evaluate(e => (e as HTMLElement).click()); } catch (e) {
    if (page.url() !== url0 || /context was destroyed|navigat|detached|Target closed/i.test(String((e as Error).message))) return;
    throw new StepError(`Could not click ${what}`);
  }
}

/** Finds a button / link and clicks it; says which one when it is missing or cannot be clicked ("Couldn't verify"). */
export async function tap(l: Locator, what: string, ms = 15_000) {
  const b = await must(visible(l, ms), `find ${what}`);
  await b.scrollIntoViewIfNeeded().catch(() => {});
  try { await b.click({ timeout: 10_000, noWaitAfter: true }); } catch {
    try { await b.evaluate(e => (e as HTMLElement).click()); } catch (e) {
      if (/context was destroyed|navigat|detached/i.test(String((e as Error).message))) return;
      throw new StepError(`Could not click ${what}`);
    }
  }
}

export const nf = (x: number | undefined | null) => x == null ? '?' : x.toLocaleString('en-US');
export const post = (r: Response) => r.request().postData() ?? '';

/** Time from `t0` until a visible element matching `sel` appears (ms), or undefined. */
export async function timeTo(page: Page, sel: string, t0: number, ms = 30_000): Promise<number | undefined> {
  return page.waitForFunction(s => [...document.querySelectorAll(s)].some(e => (e as HTMLElement).offsetWidth > 0), sel, { timeout: ms }).then(() => Date.now() - t0).catch(() => undefined);
}

// ------------------------------------------------------------------ inventory look-ups (to pick test items)

const RC_API = 'https://app.ringcreator.io/';
export const ALL_STYLES = ['Halo', 'Solitaire', 'Accented', 'Bezel Set', 'Three Stone', 'Side Stone'];
/** Style label on the page → value the store sends. */
export const styleApi = (s: string) => s === 'Bezel Set' ? 'Bezel' : s;
/** Does a setting's style text match the style filter? */
export const styleMatches = (rowStyle: string | null | undefined, style: string) => {
  const t = (rowStyle ?? '').toLowerCase();
  return ({ Halo: /halo/, Solitaire: /solitaire/, Accented: /accent/, 'Bezel Set': /bezel/, 'Three Stone': /three/, 'Side Stone': /side/ } as Record<string, RegExp>)[style]?.test(t) ?? t.includes(style.toLowerCase());
};

export interface SettingRow { id: number; stock_num: string; vendor_id: number; brand: string; short_title: string; shape: string; supported_shapes: string | null; jewelry_style: string; metal: string; total_sales_price: number; image_url?: string | null; video_url?: string | null }

async function rcPost(ctx: BrowserContext, cfg: Config, file: string, body: Record<string, string | number>) {
  const r = await ctx.request.post(RC_API + file, {
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', origin: cfg.baseUrl.replace(/\/$/, ''), referer: cfg.baseUrl },
    data: new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)])).toString(), timeout: 45_000,
  });
  if (!r.ok()) throw new StepError(`The Ring Creator inventory did not answer (HTTP ${r.status()})`);
  return r.json();
}

const settingBody = (o: { page?: number; brand?: string; style?: string; count?: boolean }) => ({
  action: 'get_ring_list', shop: 'vdbapp.myshopify.com', page_number: o.page ?? 1, sorting_field: '', sorting_seq: 'ASC', tab_view: 'grid',
  ring_style: o.style ? styleApi(o.style) : 'Halo,Solitaire,Accented,Bezel,Three Stone,Side Stone',
  metal_type: 'White Gold|14K,Yellow Gold|14K,Rose Gold|14K,White Gold|18K,Yellow Gold|18K,Platinum|',
  min_price: '0.00', max_price: '1000000.00', side_stone_type: '', setting_supported_carat: '', brands: o.brand ?? '', locale: 'en',
  ...(o.count ? { only_count_fetch: 'yes' } : {}),
});

/** How many settings a brand (and style) has, and how many pages of 12. */
export async function settingCount(ctx: BrowserContext, cfg: Config, brand?: string, style?: string): Promise<{ total: number; pages: number }> {
  const j = await rcPost(ctx, cfg, 'rb-setting-list.php', settingBody({ brand, style, count: true }));
  const total = Number(j.total_count ?? j.total ?? 0);
  return { total, pages: Number(j.page_count ?? Math.ceil(total / 12)) };
}

/** One page of settings for a brand (and style). */
export async function settingPage(ctx: BrowserContext, cfg: Config, page: number, brand?: string, style?: string): Promise<SettingRow[]> {
  const j = await rcPost(ctx, cfg, 'rb-setting-list.php', settingBody({ page, brand, style }));
  const m = typeof j.main_data === 'string' ? JSON.parse(j.main_data) : j.main_data;
  return m?.response?.body?.jewelry ?? [];
}

/**
 * A random ring setting of this brand (and style) not tested in the last 7 days.
 * Looks at random pages of the brand's settings until it finds one; `want` can narrow it (e.g. SB with a band width).
 */
export async function pickSetting(ctx: BrowserContext, cfg: Config, picks: Picks, brand: string, style?: string, want?: (r: SettingRow) => boolean, avoid: Set<string> = new Set()): Promise<{ row?: SettingRow; total: number; note?: string }> {
  const { total, pages } = await settingCount(ctx, cfg, brand, style);
  if (!total) return { total };
  const used = picks.recent('setting');
  const order = [...Array(pages).keys()].map(i => i + 1).sort(() => Math.random() - 0.5);
  let fallback: SettingRow[] = [];
  for (const pg of order.slice(0, Math.min(order.length, want ? 12 : 5))) {
    const rows = (await settingPage(ctx, cfg, pg, brand, style)).filter(r => String(r.vendor_id) && (!want || want(r)) && !avoid.has(r.stock_num));
    fallback = fallback.concat(rows);
    const fresh = rows.filter(r => !used.has(r.stock_num));
    if (fresh.length) return { row: fresh[Math.floor(Math.random() * fresh.length)], total };
  }
  const ch = picks.choose('setting', fallback, r => r.stock_num);
  return { row: ch.item, total, note: ch.item ? `every ${brand}${style ? ' ' + style : ''} setting looked at was already tested in the last ${picks.days} days, so the one tested longest ago was used` : undefined };
}

/** Stock number in a Ring Creator stone link (natural_stock_num / labgrown_stock_num / gemstone_stock_num). */
export const stoneStockOf = (href: string) => href.match(/[?&](natural|labgrown|gemstone)_stock_num=([^&]+)/)?.[2];
export const stoneTypeOf = (href: string) => href.match(/[?&](natural|labgrown|gemstone)_stock_num=/)?.[1];
export const settingStockOf = (href: string) => href.match(/[?&]ring_stock_num=([^&]+)/)?.[1];

// ------------------------------------------------------------------ Ring Creator journeys

export interface RingResult { setting?: Detail; stone?: Detail; settingRow?: SettingRow; sub?: number; cart?: string; size?: string; stoneParam?: string; reviewUrl?: string; stonesOffered?: number; settingsOffered?: number }

/** Waits for the Ring Creator list the page asks for while `action` runs; returns its rows. */
export async function rbWait(page: Page, kind: 'stone' | 'setting', action: () => Promise<unknown>, ms = 45_000) {
  const w = page.waitForResponse(isRbList(kind), { timeout: ms }).catch(() => null);
  await action();
  const rows = await rbRows(await w);
  await page.waitForFunction(p => [...document.querySelectorAll(`a[href*="${p}"]`)].some(a => (a as HTMLElement).offsetWidth > 0), kind === 'stone' ? 'rb-stone-details' : 'rb-setting-details', { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(800);
  return rows as any[];
}

/** Picks a stone from the stone step not tested in the last 7 days (looks at up to 3 pages). */
async function pickStoneLink(page: Page, picks: Picks, c: Case) {
  for (let pg = 1; pg <= 3; pg++) {
    const links = (await visibleLinks(page, 'rb-stone-details')).filter(l => stoneStockOf(l.href));
    const kind = (h: string) => (stoneTypeOf(h) === 'labgrown' ? 'labgrown' : stoneTypeOf(h) === 'gemstone' ? 'gemstone' : 'diamond') as 'labgrown' | 'gemstone' | 'diamond';
    if (!links.length) return { link: undefined, offered: 0 };
    const k = kind(links[0].href);
    const used = picks.recent(k);
    const fresh = links.filter(l => !used.has(stoneStockOf(l.href)!));
    if (fresh.length) return { link: fresh[Math.floor(Math.random() * fresh.length)], offered: links.length, kind: k };
    const next = page.locator('a.vdbrb_pagination_next').locator('visible=true').first();
    if (!(await next.count())) { const ch = picks.choose(k, links, l => stoneStockOf(l.href)!); if (ch.reused) c.note('(Every stone offered was tested in the last 7 days, so the one tested longest ago was used.)'); return { link: ch.item, offered: links.length, kind: k }; }
    c.step('All stones on this page were tested in the last 7 days: go to the next page');
    await rbWait(page, 'stone', () => next.click());
  }
  const links = (await visibleLinks(page, 'rb-stone-details')).filter(l => stoneStockOf(l.href));
  return { link: links[0], offered: links.length, kind: 'diamond' as const };
}

/**
 * The step tracker shows the chosen setting / stone: its completed step links (Change / View) point to that exact item.
 * The tracker labels a setting with its style name (e.g. "Vintage Engagement Ring"), not the product title, so the label is only noted.
 */
async function trackerShows(page: Page, c: Case, param: string, stock: string, title: string, what: string) {
  const steps = await page.$$eval('a.vdb-rc-stepper__completed-link', as => as.filter(a => (a as HTMLElement).offsetWidth > 0).map(a => ({ href: decodeURIComponent((a as HTMLAnchorElement).href), label: ((a.closest('[class*=stepper__step]') as HTMLElement | null)?.innerText ?? '').split('\n')[0].trim() })));
  // the tracker may link the base variant of the same setting (e.g. another metal of the same style number): same family counts
  const fam = (x: string) => x.split('-').slice(0, 2).join('-');
  const hit = steps.find(s => { const v = new URL(s.href, 'https://x').searchParams.get(param) ?? ''; return v === stock || (!!v && fam(v) === fam(stock)); });
  if (!c.check(!!hit, `The step tracker does not show the chosen ${what} ${title} (${stock}): ${steps.length ? 'its links point elsewhere' : 'no completed step is shown'}`)) return;

}

/** Checks the setting page shows what a shopper needs: stock #, price, metal, ring sizes, pictures. */
async function checkSettingPage(page: Page, c: Case, row?: SettingRow): Promise<Detail> {
  const d = await readDetail(page);
  const t = await mainText(page);
  c.check(!!d.stock, 'The setting page shows no stock number');
  if (row && d.stock) c.check(d.stock.split('-')[0] === row.stock_num.split('-')[0] || d.stock === row.stock_num, `The setting page shows stock # ${d.stock}, but ${row.stock_num} was opened`);
  c.check((d.price ?? 0) > 0, 'The setting page shows no price');
  c.check(/Metal (Colou?r|Type)\s*:|Metal\s*:/i.test(t), 'The setting page shows no metal');
  // the ring size dropdown ("Ring Size" / "Finger Size") is a styled control over a hidden <select>: count the select's sizes
  const sizes = await page.$$eval('select', ss => Math.max(0, ...ss.map(s => [...(s as HTMLSelectElement).options].filter(o => /^\d+(\.\d+)?$/.test(o.text.trim())).length)));
  c.check(sizes >= 5, `The setting page offers ${sizes} ring sizes`);
  const img = await page.locator('#MainContent img').evaluateAll(is => is.some(i => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0 && i.getBoundingClientRect().width > 150)).catch(() => false);
  c.check(img, 'The setting page shows no picture');
  return d;
}

/**
 * Setting first: open the setting, check its page, (optional extra checks), choose a metal and ring size, Select Setting,
 * check only compatible stones are offered, pick a fresh stone, Add to Ring, check the review, Add to Cart.
 * Returns 'nostones' when the setting has no stone in stock (the caller may try another setting).
 */
export async function settingFirst(page: Page, cfg: Config, c: Case, picks: Picks, row: SettingRow, opts: { size?: number; toCart?: boolean; extra?: (d: Detail) => Promise<void>; label?: string; onReview?: (r: RingResult) => void } = {}): Promise<RingResult | 'nostones'> {
  const size = opts.size ?? 7;
  await forgetFilters(page);
  await open(page, cfg, `${RB}rb-setting-details?in_journey=true&ring_stock_num=${encodeURIComponent(row.stock_num)}&ring_reference_id=${row.vendor_id}`, c, `${row.brand} setting "${row.short_title}" (${row.stock_num})`);
  await must(visible(page.locator('a.vdb-rc-setting-pdp__select-btn'), 30_000), `see the "Select Setting" button for ${row.stock_num}`);
  const first = await checkSettingPage(page, c, row);
  if (opts.extra) await opts.extra(first);
  await chooseMetal(page, c);
  const shown = await chooseSize(page, c, size);
  const setting = await readDetail(page);
  c.step('Click Select Setting');
  const stones = await rbWait(page, 'stone', async () => {
    await press(page, 'a.vdb-rc-setting-pdp__select-btn', '"Select Setting"');
    await page.waitForURL(/rb-stone-list|rb-ring-review/, { timeout: 30_000 }).catch(() => { throw new StepError('Select Setting did not move on to choosing a stone'); });
  });
  await trackerShows(page, c, 'ring_stock_num', setting.stock ?? row.stock_num, setting.title ?? row.short_title, 'setting');
  const supported = setting.shapes.length ? setting.shapes : (row.supported_shapes ?? row.shape ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const wrong = stones.filter(r => supported.length && r.shape && !supported.some(s => sameShape(s, r.shape)));
  c.check(!wrong.length, `${wrong.length} of ${stones.length} stones offered do not fit the setting (it takes ${supported.join(', ')}; offered e.g. ${wrong[0]?.shape} ${wrong[0]?.stock_num ?? ''})`);
  const pick = await pickStoneLink(page, picks, c);
  if (!pick.link) return 'nostones';
  c.step(`Pick stone "${pick.link.text}"`);
  await open(page, cfg, pick.link.href, undefined, `stone "${pick.link.text}"`);
  const stone = await readDetail(page);
  picks.record(pick.kind ?? 'diamond', stoneStockOf(pick.link.href)!, c.def.id, { label: stone.title });
  picks.record('setting', row.stock_num, c.def.id, { brand: row.brand, label: row.short_title });
  c.step('Click Add to Ring');
  await press(page, 'a.vdb-rc-stone-pdp__select-btn', '"Add to Ring"');
  await page.waitForURL(/rb-ring-review/, { timeout: 30_000 }).catch(() => { throw new StepError('Add to Ring did not open the completed ring'); });
  await page.waitForTimeout(2500);
  const reviewUrl = page.url();
  const r = await checkReview(page, c, stone.stock, setting.stock, setting.title);
  const res: RingResult = { setting, stone, settingRow: row, sub: r.sub, size: shown, reviewUrl, stonesOffered: stones.length };
  opts.onReview?.(res);
  if (opts.toCart === false) return res;
  res.cart = await ringToCart(page, c, r.sub, (await sizeShown(page)) || shown);
  return res;
}

/** Runs settingFirst, trying up to 3 settings when one has no stone in stock. `next` gives another setting of the same kind. */
export async function settingFirstWithRetry(page: Page, cfg: Config, c: Case, picks: Picks, first: SettingRow, next: (avoid: Set<string>) => Promise<SettingRow | undefined>, opts: Parameters<typeof settingFirst>[5] = {}): Promise<RingResult> {
  const avoid = new Set<string>();
  const empty: string[] = [];
  let row: SettingRow | undefined = first;
  for (let k = 0; k < 3 && row; k++) {
    const r = await settingFirst(page, cfg, c, picks, row, opts);
    if (r !== 'nostones') { if (empty.length) c.note(`(No stones in stock for ${list(empty)}, so another setting was used.)`); return r; }
    empty.push(`${row.short_title} (${row.stock_num})`);
    avoid.add(row.stock_num);
    picks.record('setting', row.stock_num, c.def.id, { brand: row.brand, label: row.short_title + ' (no stones)' });
    row = await next(avoid);
  }
  c.fail(`No stone could be added to any of these settings: ${list(empty)}`);
  throw new StepError('No setting with stones in stock was found');
}

/**
 * Stone first: Begin with a Stone, choose the tab (Natural / Lab-Grown / Gemstones) and shape, pick a fresh stone,
 * Add to Ring, check only compatible settings are offered (optionally filtered by brand + style), pick one, choose metal and size,
 * Select Setting, check the review, Add to Cart.
 */
/** Thrown when the stone picked has no setting at all (the caller may pick another stone). */
export class NoSettings extends StepError {}

export async function stoneFirst(page: Page, cfg: Config, c: Case, picks: Picks, opts: { tab: 'Natural' | 'Lab-Grown' | 'Gemstones'; shape?: string; brand?: string; style?: string; wantSetting?: string; toCart?: boolean; toReview?: boolean; retryNoSettings?: boolean } ): Promise<RingResult> {
  await forgetFilters(page);
  await open(page, cfg, `${RB}rb-get-started`, c, 'Design Your Ring (get started)');
  c.step('Click "Begin with a Stone"');
  await rbWait(page, 'stone', async () => {
    await tap(page.locator('a.vdbrb-stone-btn'), '"Begin with a Stone"', 30_000);
    await page.waitForURL(/rb-stone-list/, { timeout: 30_000 }).catch(() => { throw new StepError('"Begin with a Stone" did not open the stone list'); });
  });
  const tabBtn = page.locator('button.vdb-rc-stone-plp__stone-type-btn', { hasText: new RegExp(`^\\s*${opts.tab}\\s*$`) }).locator('visible=true').first();
  if (opts.tab !== 'Natural' || !/diamond_type=natural/.test(page.url())) {
    c.step(`Click the ${opts.tab} tab`);
    const rows = await rbWait(page, 'stone', async () => { await must(tabBtn.click(), `click the ${opts.tab} tab`); });
    c.check(rows.length > 0 || (await visibleLinks(page, 'rb-stone-details')).length > 0, `The ${opts.tab} tab shows no stones`);
  }
  if (opts.shape) {
    c.step(`Choose shape ${opts.shape}`);
    const tile = page.locator('button[class*="vdbrb_list_item_a_shape"]', { hasText: new RegExp(`^\\s*${opts.shape}\\s*$`, 'i') }).locator('visible=true').first();
    await rbWait(page, 'stone', async () => { await must(tile.click(), `choose the ${opts.shape} shape`); });
  }
  const pick = await pickStoneLink(page, picks, c);
  if (!pick.link) { c.fail(`No ${opts.tab}${opts.shape ? ' ' + opts.shape : ''} stones are shown to choose from`); throw new StepError('No stone to pick'); }
  c.step(`Open "${pick.link.text}"`);
  await open(page, cfg, pick.link.href, undefined, `stone "${pick.link.text}"`);
  const stone = await readDetail(page);
  const st = await mainText(page);
  c.check(!!stone.stock && (stone.price ?? 0) > 0, `The stone page shows no ${stone.stock ? 'price' : 'stock number'}`);
  if (opts.tab !== 'Gemstones') {
    const missing = ['Carat', 'Color', 'Clarity', 'Cut'].filter(k => !new RegExp(`\\b${k}\\b`, 'i').test(st));
    c.check(!missing.length, `The stone page does not show ${missing.join(', ')}`);
  }
  const stoneParam = stoneTypeOf(pick.link.href);
  picks.record(pick.kind ?? 'diamond', stoneStockOf(pick.link.href)!, c.def.id, { label: stone.title });
  c.step('Click Add to Ring');
  const settingRows = await rbWait(page, 'setting', async () => {
    await press(page, 'a.vdb-rc-stone-pdp__select-btn', '"Add to Ring"');
    await page.waitForURL(/rb-setting-list|rb-ring-review/, { timeout: 30_000 }).catch(() => { throw new StepError('Add to Ring did not move on to choosing a setting'); });
  });
  const res: RingResult = { stone, stoneParam };
  await trackerShows(page, c, `${stoneParam ?? 'natural'}_stock_num`, stone.stock ?? stoneStockOf(pick.link.href)!, stone.title ?? '', 'stone');
  if (stoneParam) c.check(new RegExp(`${stoneParam}_stock_num=`).test(page.url()), `The ${opts.tab} stone is no longer in the page address at the setting step (${page.url().replace(cfg.baseUrl, '/')})`);
  const shape = stone.shape ?? opts.shape;
  let rows = settingRows as any[];
  if (opts.brand || opts.style) {
    const u = new URL(page.url());
    if (opts.brand) u.searchParams.set('brands', opts.brand);
    if (opts.style) u.searchParams.set('ring_style', opts.style);
    c.step(`Filter the settings: ${[opts.brand && 'Brand ' + opts.brand, opts.style && 'Style ' + opts.style].filter(Boolean).join(' + ')}`);
    rows = await rbWait(page, 'setting', () => open(page, cfg, u.toString(), undefined, 'the filtered setting list'));
  }
  res.settingsOffered = rows.length;
  if (shape) {
    const wrong = rows.filter(r => r.supported_shapes && !String(r.supported_shapes).split(',').some((s: string) => sameShape(s.trim(), shape)));
    c.check(!wrong.length, `${wrong.length} of ${rows.length} settings offered do not support ${shape} (e.g. ${wrong[0]?.short_title} ${wrong[0]?.stock_num}, supports ${wrong[0]?.supported_shapes})`);
  }
  const links = (await visibleLinks(page, 'rb-setting-details')).filter(l => settingStockOf(l.href));
  if (!links.length) {
    const msg = `No settings are offered for the ${shape ?? ''} ${opts.tab.toLowerCase()} stone ${stone.title ?? ''} (${stone.stock ?? ''})${opts.brand ? ` (brand ${opts.brand}${opts.style ? ', ' + opts.style : ''})` : ''}`;
    if (opts.retryNoSettings) throw new NoSettings(msg);
    c.fail(msg); throw new StepError('No setting to pick');
  }
  const wantLink = opts.wantSetting ? links.find(l => settingStockOf(l.href) === opts.wantSetting) : undefined;
  const chosen = wantLink ?? picks.choose('setting', links, l => decodeURIComponent(settingStockOf(l.href)!)).item!;
  if (opts.toReview === false) return res;
  c.step(`Pick setting "${chosen.text}"`);
  await open(page, cfg, chosen.href, undefined, `setting "${chosen.text}"`);
  await must(visible(page.locator('a.vdb-rc-setting-pdp__select-btn'), 30_000), 'see the "Select Setting" button');
  const sRow = rows.find(r => r.stock_num === decodeURIComponent(settingStockOf(chosen.href)!));
  await checkSettingPage(page, c);
  await chooseMetal(page, c);
  res.size = await chooseSize(page, c, 7);
  const setting = await readDetail(page);
  picks.record('setting', decodeURIComponent(settingStockOf(chosen.href)!), c.def.id, { brand: sRow ? brandOf(sRow.vendor_id) : undefined, label: setting.title });
  c.step('Click Select Setting');
  await press(page, 'a.vdb-rc-setting-pdp__select-btn', '"Select Setting"');
  await page.waitForURL(/rb-ring-review/, { timeout: 30_000 }).catch(() => { throw new StepError('Select Setting did not open the completed ring'); });
  await page.waitForTimeout(2500);
  res.reviewUrl = page.url();
  const r = await checkReview(page, c, stone.stock, setting.stock, setting.title);
  Object.assign(res, { setting, sub: r.sub, settingRow: sRow });
  if (opts.toCart === false) return res;
  res.cart = await ringToCart(page, c, r.sub, (await sizeShown(page)) || res.size);
  return res;
}

/** One line describing a finished ring journey. */
export const ringLine = (r: RingResult) => `${r.setting?.title ?? '?'} (${r.setting?.stock ?? '?'}, ${fmt$(r.setting?.price)}) + ${r.stone?.title ?? '?'} (${r.stone?.stock ?? '?'}, ${fmt$(r.stone?.price)}) = ${fmt$(r.sub)}${r.cart ? '; ' + r.cart : ''}`;

export { money, list, fmt$ };
