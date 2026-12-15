// Phase 3 · Natural diamond search (ND-01 … ND-12) and lab-grown diamond search (LG-01 … LG-08).
// The diamond opened and added to the cart is picked at random and not picked again within 7 days.
import type { Browser, Page, Response } from 'playwright';
import type { Config } from '../config.js';
import { Case, StepError, fmt$, forgetFilters, isVisible, list, money, must, visible } from '../journeys/harness.js';
import { DS, isPage1, param, type Card, type Diamond } from '../journeys/diamond.js';
import { tap, E2ESuite, cartJson, e2eContext, headerLinksOf, nf, open, post, sameShape, timeTo } from './common.js';
import { shuffle, type Picks } from './picks.js';

const NAT = 'apps/vdb-app/search-filters?structure=new';
const LAB = 'apps/vdb-app/search-filters?structure=new&diamondSearchType=Lab_grown_Diamond';
const SHAPES = ['Round', 'Oval', 'Pear', 'Cush Brill', 'Emerald', 'Princess', 'Asscher', 'Marquise', 'Heart'];
const FANCY = ['Blue', 'Pink', 'Orange', 'Green', 'Yellow', 'Brown'];
const CL = ['FL', 'IF', 'VVS1', 'VVS2', 'VS1', 'VS2', 'SI1', 'SI2', 'SI3', 'I1'];
const CO = ['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N'];

const appErrors = (suite: E2ESuite, id: string) => suite.errors.filter(e => e.caseId === id && e.kind !== 'http');
const bad = (s: DS, cards: Card[], ok: (k: Card, d?: Diamond) => boolean) => cards.filter(k => !ok(k, s.byId.get(k.id)));
const names = (xs: Card[]) => list(xs.map(x => x.name), 3);

/** Opens a search page from its address and waits for the results (pressing Search if the page does not search by itself). */
async function openSearched(page: Page, cfg: Config, s: DS, c: Case | undefined, url: string, what: string) {
  await forgetFilters(page);
  const wait = page.waitForResponse(isPage1, { timeout: 25_000 }).catch(() => null);
  await open(page, cfg, url, c, what);
  const auto = !!(await wait);
  if (!auto) await s.search(c, undefined, `pressing Search on ${what}`);
  await page.waitForTimeout(1500);
  return auto;
}

/** Scrolls the results until no more cards load (or `max` cards). Returns the cards and how many scrolls it took. */
async function scrollAll(page: Page, s: DS, max = 600) {
  let cards = await s.cards();
  let still = 0;
  for (let k = 0; k < 160 && cards.length < max && still < 4; k++) {
    const n = cards.length;
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight - 1700));
    await page.waitForFunction(m => document.querySelectorAll('.vdb-search-result-block').length > m, n, { timeout: still ? 10_000 : 6000 }).catch(() => {});
    await page.waitForTimeout(still ? 1500 : 700);
    cards = await s.cards();
    still = cards.length === n ? still + 1 : 0;
  }
  return cards;
}

/** Picks a diamond from the cards that was not tested in the last 7 days. */
function freshCard(s: DS, picks: Picks, kind: 'diamond' | 'labgrown', cards: Card[], c: Case) {
  const ch = picks.choose(kind, cards, k => s.byId.get(k.id)?.stock_num ?? k.id);
  if (ch.reused) c.note('(Every diamond shown was tested in the last 7 days; the one tested longest ago was used.)');
  return ch.item;
}

/** ND-11 / LG-07 detail: the fields a shopper needs, a picture or video (or a fallback), and the price. */
async function readPanel(page: Page) {
  const panel = page.locator('.vdb-w-50.vdb-padd-right-0').locator('visible=true').first();
  const text = await panel.innerText().catch(() => '');
  const val = (l: string) => (text.match(new RegExp('(?:^|\\n)\\s*' + l.replace('#', '\\#') + '\\s*\\n\\s*([^\\n]+)')) || [])[1]?.trim();
  const price = money(await page.locator('.vdb-price-text').locator('visible=true').first().innerText().catch(() => '')) ?? money(text.match(/\$\s*[\d,]+\.\d\d/)?.[0]);
  return { text, val, price, stock: val('Stock#') };
}

/** ND-01 … ND-07, ND-10: natural diamond form, default search, shape, combined, every shape, fancy colours, advanced filters, clear / modify / new. */
export async function naturalFilters(browser: Browser, cfg: Config, suite: E2ESuite, _picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  const s = new DS(page, cfg);
  const shared: { oval?: number } = {};
  try {
    await suite.run('ND-01', page, async c => {
      const t0 = Date.now();
      await forgetFilters(page);
      await open(page, cfg, NAT, c, 'Natural diamond search');
      const ms = await timeTo(page, 'a.vdb-search-diamond-data-wrap', t0, 30_000);
      if (!c.check(ms != null, 'The search page did not show its form within 30 s')) return;
      await page.waitForTimeout(2500);
      c.check(/vdb-rb-active-tab/.test((await page.locator('#vdbrb_natural_tab').first().getAttribute('class')) ?? ''), 'The Natural Diamonds tab is not the active tab');
      const text = await page.locator('main').innerText();
      const missing = ['Shape', 'Carat', 'Color', 'Fancy', 'Clarity', 'Cut', 'Polish', 'Symmetry', 'Budget', 'Advanced Filters'].filter(h => !new RegExp('(^|\\n)\\s*' + h + '( Grade)?\\s*(\\n|$)', 'i').test(text));
      c.check(!missing.length, `These filters are missing: ${missing.join(', ')}`);
      const errs = appErrors(suite, 'ND-01');
      c.check(!errs.length, `${errs.length} JavaScript errors from the store's apps: ${list(errs.map(e => e.text), 2)}`);
      c.actual = `Form shown after ${((ms ?? 0) / 1000).toFixed(1)} s with the Natural tab active and all 10 filter groups; ${errs.length} app errors (third-party scripts are not counted).`;
    });

    await suite.run('ND-02', page, async c => {
      await s.open(c);
      const r = await s.search(c, undefined, 'pressing Search with no filters');
      const cards = await s.cards();
      c.check((r.total ?? 0) > 0, `Search with no filters shows ${nf(r.total)} results`);
      const b = cards.filter(k => !k.shape || !k.carat || !k.color || !k.clarity || !k.price);
      c.check(cards.length > 0, 'No result cards are shown');
      c.check(!b.length, `${b.length} cards are missing shape, carat, colour, clarity or price: ${names(b)}`);
      c.actual = `${nf(r.total)} results; ${cards.length} cards, each with shape, carat, colour, clarity and price.`;
    });

    await suite.run('ND-03', page, async c => {
      await s.open(c);
      await s.shape('Oval', c);
      const r = await s.search(c);
      shared.oval = r.total;
      const hidden = await page.locator('#shape-data-wrap').first().inputValue().catch(() => '');
      c.check(hidden === 'Oval', `#shape-data-wrap is "${hidden}" instead of Oval`);
      c.check(new URL(page.url()).searchParams.get('shapes') === 'Oval', `The page address does not have shapes=Oval (${page.url().replace(cfg.baseUrl, '/')})`);
      const cards = await s.cards();
      if (!cards.length) { c.fail('Oval shows no diamonds'); return; }
      const b = bad(s, cards, (k, d) => sameShape(d?.shape ?? k.shape, 'Oval') && /^oval/i.test(k.name));
      c.check(!b.length, `${b.length} of ${cards.length} cards are not Oval: ${names(b)}`);
      c.actual = `${nf(r.total)} results; shape set to Oval in the form and the address; all ${cards.length} cards start with "Oval".`;
    });

    await suite.run('ND-04', page, async c => {
      await s.open(c);
      await s.shape('Oval', c);
      await s.fill('vdbrb_min_carat_web', '1.00', 'minimum carat', c);
      await s.fill('vdbrb_max_carat_web', '2.00', 'maximum carat', c);
      await s.slider('vbdrb_white_color_web', 'G', 'H', 'Color', c);
      await s.slider('vbdrb_clarity_web', 'VS1', 'VS2', 'Clarity', c);
      await s.fill('vdbrb_min_budget_web', '50', 'minimum budget', c);
      await s.fill('vdbrb_max_budget_web', '60000', 'maximum budget', c);
      const r = await s.search(c);
      if (shared.oval != null && r.total != null) c.check(r.total < shared.oval, `Combined filters show ${nf(r.total)} results, not fewer than Oval alone (${nf(shared.oval)})`);
      const cards = await s.cards();
      if (!cards.length) { c.blocked(`No diamonds match Oval, 1–2 ct, G–H, VS1–VS2, $50–$60,000 (${nf(r.total)} results), so the cards could not be checked`); return; }
      const b = bad(s, cards, (k, d) => { const ct = Number(d?.size ?? k.carat), p = Number(d?.total_sales_price ?? k.price); return sameShape(d?.shape ?? k.shape, 'Oval') && ct >= 1 && ct <= 2 && ['G', 'H'].includes(d?.color ?? k.color ?? '') && ['VS1', 'VS2'].includes(d?.clarity ?? k.clarity ?? '') && p >= 50 && p <= 60000; });
      c.check(!b.length, `${b.length} of ${cards.length} cards are outside a chosen range: ${names(b)}`);
      c.actual = `${nf(r.total)} results (Oval alone: ${nf(shared.oval)}); ${cards.length - b.length} of ${cards.length} cards inside every range.`;
    });

    await suite.run('ND-05', page, async c => {
      const out: string[] = [];
      for (const sh of SHAPES) {
        await s.open(c);
        await s.shape(sh, c);
        const r = await s.search(c, undefined, `pressing Search with ${sh}`);
        const cards = await s.cards();
        if (!(r.total ?? 0) || !cards.length) { c.fail(`${sh} shows 0 results`); out.push(`${sh} 0`); continue; }
        const b = bad(s, cards, (k, d) => sameShape(d?.shape ?? k.shape, sh));
        c.check(!b.length, `${sh}: ${b.length} of ${cards.length} cards are another shape (${names(b)})`);
        out.push(`${sh} ${nf(r.total)}`);
      }
      c.actual = out.join(', ') + '.';
    }, [], 360_000);

    await suite.run('ND-06', page, async c => {
      const out: string[] = [];
      for (const col of FANCY) {
        await openSearched(page, cfg, s, c, `${NAT}&fancy=${col}`, `fancy ${col}`);
        const total = await s.shownCount();
        const cards = await s.cards();
        if (!(total ?? 0) || !cards.length) { c.fail(`Fancy ${col} shows 0 results`); out.push(`${col} 0`); continue; }
        const wrong = bad(s, cards, (k, d) => d ? new RegExp(col, 'i').test(d.fancy_color_dominant_color ?? '') : new RegExp(col, 'i').test(k.name));
        c.check(!wrong.length, `Fancy ${col}: ${wrong.length} of ${cards.length} cards are not ${col}`);
        if (!(await page.locator('#set_tab_view_grid').first().getAttribute('class').catch(() => ''))?.includes('vdb-current')) await page.locator('#set_tab_view_grid').first().click().catch(() => {});
        await page.waitForTimeout(1200);
        const imgs = await page.$$eval('.vdb-search-result-block img', is => is.filter(i => (i as HTMLElement).offsetWidth > 20).map(i => ({ ok: (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0, src: (i as HTMLImageElement).currentSrc || (i as HTMLImageElement).src })));
        const broken = imgs.filter(i => !i.ok);
        c.check(!broken.length, `Fancy ${col}: ${broken.length} of ${imgs.length} images are broken in grid view (${list(broken.map(b => b.src), 2)})`);
        out.push(`${col} ${nf(total)} (${imgs.length - broken.length}/${imgs.length} images)`);
      }
      c.actual = out.join(', ') + '.';
    }, [], 360_000);

    await suite.run('ND-07', page, async c => {
      await s.open(c);
      c.step('Open Advanced Filters');
      await tap(page.locator('#vdbrb_advanced_filter'), 'open "Advanced Filters"');
      await page.waitForTimeout(1200);
      const tagged: string[] = [];
      for (const n of ['depth', 'table']) if (await isVisible(page.locator(`input.vdbrb_min_${n}_web`))) tagged.push(n === 'depth' ? 'Depth' : 'Table');
      await s.slider('vbdrb_fluorescence_web', 'None', 'None', 'Fluorescence', c);
      c.step('Choose lab GIA');
      const gia = page.locator('a.vdbrb_list_item_a_lab_style', { hasText: /^\s*GIA\s*$/ }).locator('visible=true').first();
      const labOk = await gia.click({ timeout: 8000 }).then(() => true).catch(() => false);
      for (const [n, lo, hi] of [['Depth', '55', '70'], ['Table', '50', '65']] as const) {
        if (!tagged.includes(n)) continue;
        await s.fill(`vdbrb_min_${n.toLowerCase()}_web`, lo, `minimum ${n.toLowerCase()}`, c);
        await s.fill(`vdbrb_max_${n.toLowerCase()}_web`, hi, `maximum ${n.toLowerCase()}`, c);
      }
      const r = await s.search(c);
      const url = decodeURIComponent(page.url());
      c.check(param(r.req, 'flour_data_wrap') === 'None', `The search used fluorescence "${param(r.req, 'flour_data_wrap')}" instead of None`);
      if (labOk) c.check(/GIA/.test(decodeURIComponent(r.req)), 'The search did not use lab GIA');
      else c.fail('Could not choose lab GIA in Advanced Filters');
      for (const [n, k] of [['Depth', 'depth'], ['Table', 'table']] as const) {
        if (!tagged.includes(n)) { c.fail(`No ${n} range boxes in Advanced Filters`); continue; }
        const lo = n === 'Depth' ? 55 : 50, hi = n === 'Depth' ? 70 : 65;
        c.check(Number(param(r.req, `${k}_min`)) === lo && Number(param(r.req, `${k}_max`)) === hi, `The search used ${n.toLowerCase()} ${param(r.req, `${k}_min`)} – ${param(r.req, `${k}_max`)} instead of ${lo} – ${hi}`);
        c.check(new RegExp(`${k}_min=${lo}`).test(url), `The page address does not have ${k}_min=${lo}`);
      }
      const cards = await s.cards();
      if (!cards.length) { c.blocked(`No diamonds match these advanced filters (${nf(r.total)} results), so the results could not be checked`); return; }
      const why = (d?: Diamond) => !d ? '' : [(d.fluor_intensity ?? 'None') !== 'None' && `fluorescence ${d.fluor_intensity}`, labOk && !/GIA/i.test((d as any).lab ?? 'GIA') && `lab ${(d as any).lab}`,
        d.depth_percent != null && !(Number(d.depth_percent) >= 55 && Number(d.depth_percent) <= 70) && `depth ${d.depth_percent}`, d.table_percent != null && !(Number(d.table_percent) >= 50 && Number(d.table_percent) <= 65) && `table ${d.table_percent}`].filter(Boolean).join(', ');
      const b = bad(s, cards, (_k, d) => !why(d));
      c.check(!b.length, `${b.length} of ${cards.length} diamonds do not match fluorescence None, GIA, depth 55–70, table 50–65 (${list(b.map(k => `${k.name}: ${why(s.byId.get(k.id))}`), 3)})`);
      c.actual = `Fluorescence None, lab GIA, depth 55–70, table 50–65: ${nf(r.total)} results, ${cards.length - b.length} of ${cards.length} shown match; filters in the search and the address.`;
    });

    await suite.run('ND-10', page, async c => {
      await s.open(c);
      const full = (await s.search(c, undefined, 'pressing Search with no filters')).total;
      await s.open(c);
      await s.shape('Oval', c);
      await s.fill('vdbrb_min_carat_web', '1.00', 'minimum carat', c);
      c.step('Click Clear Search, then Search');
      await tap(page.locator('a.vdb-clear-search', { hasText: 'Clear Search' }), '"Clear Search"');
      await page.waitForTimeout(1500);
      const cleared = (await s.search(c)).total;
      c.check((cleared ?? 0) > 0, `After Clear Search, Search shows ${nf(cleared)} results`);
      if (full != null) c.check(cleared === full, `After Clear Search, Search shows ${nf(cleared)} results, not the full ${nf(full)}`);
      await s.open(c);
      await s.shape('Oval', c);
      await s.search(c);
      c.step('Click Modify Search');
      await tap(page.locator('a.vdb-modify-search'), '"Modify Search"');
      await page.waitForTimeout(1500);
      c.check(await s.shapeActive('Oval'), 'Modify Search lost the Oval shape');
      await s.search(c);
      c.step('Click New Search');
      await tap(page.locator('a.vdb-new-search'), '"New Search"');
      await page.waitForTimeout(2000);
      c.check(!(await s.shapeActive('Oval')), 'New Search kept the Oval shape');
      const cmin = await s.value('vdbrb_min_carat_web');
      c.check(!cmin || Number(cmin) === 0, `New Search kept a minimum carat of ${cmin}`);
      c.actual = `Clear Search → ${nf(cleared)} results (full set ${nf(full)}); Modify Search keeps Oval; New Search resets the filters.`;
    });
  } finally { await ctx.close().catch(() => {}); }
}

/** ND-08, ND-09, ND-11, ND-12: sort, paging, detail of a random diamond, add it to the cart. */
export async function naturalResults(browser: Browser, cfg: Config, suite: E2ESuite, picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  const s = new DS(page, cfg);
  try {
    await suite.run('ND-08', page, async c => {
      await s.open(c);
      await s.search(c);
      const sortBy = async (label: string, field: string, dir: 'ASC' | 'DESC', act: () => Promise<unknown>) => s.search(c, act, `sorting by ${label} ${dir === 'ASC' ? 'low to high' : 'high to low'}`, (r: Response) => isPage1(r) && new RegExp(`${field}%22%3A%22${dir}`).test(post(r)));
      const inOrder = (xs: number[], asc: boolean) => xs.findIndex((v, i) => i > 0 && (asc ? v < xs[i - 1] : v > xs[i - 1]));
      c.step('Open Sort');
      await tap(page.getByText('Sort', { exact: true }), 'open "Sort"');
      await page.waitForTimeout(800);
      const asc = await sortBy('Total Price', 'total_sales_price', 'ASC', async () => tap(page.locator('a.vdb-available_sorting', { hasText: /^\s*Total Price\s*$/ }), '"Total Price"'));
      const pa = asc.items.map(d => Number(d.total_sales_price));
      const ia = inOrder(pa, true);
      c.check(ia < 0, `Price low → high is out of order: ${fmt$(pa[ia - 1])} before ${fmt$(pa[ia])}`);
      const desc = await sortBy('Total Price', 'total_sales_price', 'DESC', async () => tap(page.locator('a.vdb-selected_sorting_change_total_sales_price'), '"high to low"'));
      const pd = desc.items.map(d => Number(d.total_sales_price));
      const id = inOrder(pd, false);
      c.check(id < 0, `Price high → low is out of order: ${fmt$(pd[id - 1])} before ${fmt$(pd[id])}`);
      const firstIds = (await s.cards()).slice(0, 6).map(k => k.id);
      c.step('Switch to list view and back to grid view');
      await page.locator('a.vdb-grid_sort_nav_con_close').locator('visible=true').first().click().catch(() => {});
      for (const v of ['list', 'grid']) { await page.locator(`#set_tab_view_${v}`).first().click().catch(() => {}); await page.waitForTimeout(2500); }
      const afterIds = (await s.cards()).slice(0, 6).map(k => k.id);
      c.check(firstIds.length > 0 && firstIds.join() === afterIds.join(), 'The price high → low order was lost after switching list / grid view');
      await s.open(c);
      await s.search(c);
      await tap(page.getByText('Sort', { exact: true }), 'open "Sort"');
      await page.waitForTimeout(800);
      const ct = await sortBy('Carat', 'size', 'ASC', async () => tap(page.locator('a.vdb-available_sorting', { hasText: /^\s*Carat\s*$/ }), '"Carat"'));
      const ca = ct.items.map(d => Number(d.size));
      const ic = inOrder(ca, true);
      c.check(ic < 0, `Carat low → high is out of order: ${ca[ic - 1]} ct before ${ca[ic]} ct`);
      c.actual = `Price low → high (${fmt$(pa[0])} first), high → low (${fmt$(pd[0])} first), kept after list/grid switch; carat low → high (${ca[0]} ct first).`;
    });

    await suite.run('ND-09', page, async c => {
      await s.open(c);
      await s.search(c);
      const pn = async () => Number(await page.locator('#page_number').first().inputValue().catch(() => '0'));
      const p0 = await pn();
      let cards = await s.cards();
      const n0 = cards.length;
      c.step('Go to the next page (scroll to load more)');
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight - 1700));
      await page.waitForFunction(n => document.querySelectorAll('.vdb-search-result-block').length > n, n0, { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(1500);
      c.step('Load more again');
      cards = await s.cards();
      const n1 = cards.length;
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight - 1700));
      await page.waitForFunction(n => document.querySelectorAll('.vdb-search-result-block').length > n, n1, { timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(1500);
      cards = await s.cards();
      const p2 = await pn();
      c.check(cards.length > n0, `The next page does not load (cards stay at ${n0})`);
      c.check(p2 > p0, `#page_number does not advance (${p0} → ${p2})`);
      const stocks = cards.map(k => s.byId.get(k.id)?.stock_num ?? k.id);
      const dup = [...new Set(stocks.filter((x, i) => stocks.indexOf(x) !== i))];
      c.check(!dup.length, `The same stock number appears on more than one page: ${list(dup)}`);
      c.actual = `Cards ${n0} → ${n1} → ${cards.length}; #page_number ${p0} → ${p2}; no stock number repeated.`;
    });

    let picked: Card | undefined; let panelPrice: number | undefined; let panelStock: string | undefined;
    await suite.run('ND-11', page, async c => {
      const shape = shuffle(SHAPES)[0];
      await s.open(c);
      await s.shape(shape, c);
      await s.search(c, undefined, `pressing Search with ${shape} (shape picked at random)`);
      const cards = await scrollAll(page, s, 48);
      picked = freshCard(s, picks, 'diamond', cards, c);
      if (!picked) { c.blocked(`No ${shape} diamonds to open`); return; }
      const d = s.byId.get(picked.id);
      picks.record('diamond', d?.stock_num ?? picked.id, 'ND-11', { label: picked.name });
      await page.evaluate(id => document.querySelector(`.vdb-search-result-block[data-prids="${id}"]`)?.scrollIntoView({ block: 'center' }), picked.id);
      const before = (await s.cards()).length;
      await s.openDetail(picked, c);
      const p = await readPanel(page);
      panelPrice = p.price; panelStock = p.stock;
      const need = ['Stock#', 'Shape', 'Carat', 'Color', 'Clarity', 'Cut', 'Polish', 'Symmetry', 'Fluorescence', 'Lab', 'Depth', 'Table', 'Measurements', 'Ratio'];
      const missing = need.filter(l => !p.val(l));
      c.check(!missing.length, `The detail panel is missing: ${missing.join(', ')}`);
      c.check(p.price != null && p.price > 0, 'The detail panel shows no price');
      const img = await page.locator('img.vdb-image-cover').locator('visible=true').first().evaluate(i => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0).catch(() => false);
      let media = img ? 'image shown' : '';
      if (await isVisible(page.locator('a.vdb-video_url_open'))) {
        c.step('Click the video thumbnail');
        await page.locator('a.vdb-video_url_open').locator('visible=true').first().click().catch(() => {});
        const frame = page.locator('.vdb-custom-modal iframe').locator('visible=true').first();
        if (await frame.waitFor({ timeout: 10_000 }).then(() => true).catch(() => false)) {
          const src = (await frame.getAttribute('src')) ?? '';
          const st = await page.request.get(src, { timeout: 20_000 }).then(r => r.status()).catch(() => -1);
          if (st > 0 && st < 400) media += (media ? ', ' : '') + 'video plays';
          else c.check(img, `The video does not load (${st > 0 ? 'error ' + st : 'no answer'}) and there is no picture to fall back on: ${src}`);
          if (st >= 400 && img) c.warn(`The video for ${d?.stock_num ?? picked.name} does not load (error ${st}); the picture is shown instead`);
          await page.locator('.vdb-custom-modal .vdb-close').locator('visible=true').first().click().catch(() => {});
          await page.waitForTimeout(600);
        }
      }
      c.check(!!media, 'No picture or video is shown and there is no fallback');
      c.step('Click Close');
      await tap(page.locator('#back_to_search_a'), '"Close"');
      await page.waitForTimeout(1500);
      const back = await page.evaluate(id => { const e = document.querySelector(`.vdb-search-result-block[data-prids="${id}"]`); if (!e) return null; const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }, picked.id);
      const after = (await s.cards()).length;
      c.check(back !== null, 'Close did not return to the same results (the opened diamond is no longer listed)');
      if (back === false) c.note('(After Close the results are the same, but the page is scrolled away from the diamond that was opened.)');
      c.check(after >= before - 1, `Close returned to fewer results (${before} → ${after})`);
      c.actual = `${picked.name} (${p.stock}, picked at random among ${shape} diamonds not tested in 7 days): all ${need.length} details, ${fmt$(p.price)}, ${media}; Close returns to the same results.`;
    });

    await suite.run('ND-12', page, async c => {
      if (!picked) throw new StepError('No diamond was opened in ND-11');
      await s.openDetail(picked, c);
      const p = await readPanel(page);
      c.step('Click Add To Cart');
      await tap(page.locator('button.vdb-addbutton'), '"Add To Cart"');
      await page.waitForURL(/\/cart/, { timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(2000);
      const cart = await cartJson(page);
      if (!cart) throw new StepError('Could not read the cart');
      const stock = p.stock ?? panelStock;
      const line = cart.items.find(i => (stock && (i.sku === stock || i.sku.endsWith(stock))) || i.title.replace(/\s+/g, ' ').startsWith(picked!.name));
      if (!c.check(!!line, `The cart does not contain ${picked.name} (${stock}) after Add To Cart`)) return;
      const price = line!.final_line_price / 100 / (line!.quantity || 1);
      c.check(Math.abs(price - (p.price ?? panelPrice ?? 0)) < 0.01, `The cart price ${fmt$(price)} differs from the detail panel ${fmt$(p.price ?? panelPrice)}`);
      c.check(!stock || line!.sku.endsWith(stock), `The cart stock number ${line!.sku} differs from the detail panel ${stock}`);
      c.actual = `Cart line "${line!.title}" (${line!.sku}) at ${fmt$(price)}, same as the detail panel.`;
    });
  } finally { await ctx.close().catch(() => {}); }
}

/** LG-01 … LG-08: lab-grown diamond search. */
export async function labGrown(browser: Browser, cfg: Config, suite: E2ESuite, picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  const s = new DS(page, cfg);
  try {
    await suite.run('LG-01', page, async c => {
      await s.open(c, LAB);
      const h = await page.getByText(/Lab-Grown Diamonds Search/i).locator('visible=true').count();
      c.check(h > 0, 'The heading does not say "Lab-Grown Diamonds Search"');
      c.check(/vdb-rb-active-tab/.test((await page.locator('#vdbrb_labgrown_tab').first().getAttribute('class')) ?? ''), 'The Lab-Grown tab is not the active tab');
      const v = await page.locator('#hdn_search_type_lab').first().inputValue().catch(() => '');
      c.check(!!v && v !== '0', `#hdn_search_type_lab is "${v || 'missing'}" (not set for lab-grown)`);
      c.actual = `"Lab-Grown Diamonds Search" with the Lab-Grown tab active; #hdn_search_type_lab = ${v}.`;
    });

    await suite.run('LG-02', page, async c => {
      await s.open(c, LAB);
      const r = await s.search(c);
      c.check((r.total ?? 0) > 0, `The lab-grown search shows ${nf(r.total)} results`);
      const cards = (await s.cards()).slice(0, 3);
      if (!cards.length) { c.fail('No lab-grown diamonds are shown'); return; }
      const out: string[] = [];
      for (const k of cards) {
        const d = s.byId.get(k.id);
        await s.openDetail(k, c);
        const p = await readPanel(page);
        const lab = d?.lab_grown !== false && !/natural/i.test(p.val('Type') ?? '');
        c.check(lab, `${k.name} (${p.stock}) is a natural diamond in the lab-grown results`);
        out.push(`${k.name} ${lab ? 'lab-grown' : 'NATURAL'}`);
        await page.locator('#back_to_search_a').locator('visible=true').first().click().catch(() => {});
        await page.waitForTimeout(1200);
      }
      c.actual = `${nf(r.total)} results; opened ${out.join(', ')}.`;
    });

    await suite.run('LG-03', page, async c => {
      await s.open(c, NAT);
      const natShapes = await page.$$eval('a.vdbrb_list_item_a_shape_style', es => es.filter(e => (e as HTMLElement).offsetWidth > 0).map(e => (e as HTMLElement).innerText.trim()));
      const natCut = await page.evaluate(() => { const i = [...document.querySelectorAll('input.vbdrb_cut_grade_web')].find(x => (x.previousElementSibling as HTMLElement | null)?.offsetWidth) as HTMLInputElement | undefined; return ((window as any).jQuery?.(i).data('ionRangeSlider')?.options?.values ?? []) as string[]; });
      await s.open(c, LAB);
      const labShapes = await page.$$eval('a.vdbrb_list_item_a_shape_style', es => es.filter(e => (e as HTMLElement).offsetWidth > 0).map(e => (e as HTMLElement).innerText.trim()));
      const labCut = await page.evaluate(() => { const i = [...document.querySelectorAll('input.vbdrb_cut_grade_web')].find(x => (x.previousElementSibling as HTMLElement | null)?.offsetWidth) as HTMLInputElement | undefined; return ((window as any).jQuery?.(i).data('ionRangeSlider')?.options?.values ?? []) as string[]; });
      c.check(labShapes.includes('Radiant'), `The lab-grown Shape row has no Radiant (it shows ${labShapes.filter(Boolean).join(', ')})`);
      c.check(labCut.includes('8X'), `The lab-grown Cut Grade has no 8X (it offers ${labCut.join(', ')})`);
      if (natShapes.includes('Radiant')) c.note('(Radiant is also offered on the natural search.)');
      if (natCut.includes('8X')) c.note('(8X is also offered on the natural search.)');
      const out: string[] = [];
      if (labShapes.includes('Radiant')) {
        await s.shape('Radiant', c);
        const r = await s.search(c, undefined, 'pressing Search with Radiant');
        c.check((r.total ?? 0) > 0, 'Lab-grown Radiant returns 0 results');
        out.push(`Radiant ${nf(r.total)}`);
      }
      if (labCut.includes('8X')) {
        await s.open(c, LAB);
        await s.slider('vbdrb_cut_grade_web', '8X', '8X', 'Cut Grade', c);
        const r = await s.search(c, undefined, 'pressing Search with cut 8X');
        c.check((r.total ?? 0) > 0, 'Lab-grown cut 8X returns 0 results');
        out.push(`8X ${nf(r.total)}`);
      }
      c.actual = `Lab-grown offers ${['Radiant', '8X'].filter(x => labShapes.includes(x) || labCut.includes(x)).join(' and ')} (natural: ${natShapes.includes('Radiant') ? 'Radiant' : 'no Radiant'}, ${natCut.includes('8X') ? '8X' : 'no 8X'}); results: ${out.join(', ')}.`;
    });

    await suite.run('LG-04', page, async c => {
      const out: string[] = [];
      for (const col of ['Pink', 'Yellow', 'Blue', 'Green', 'Orange', 'Brown']) {
        await openSearched(page, cfg, s, c, `${LAB}&fancy=${col}`, `lab-grown fancy ${col}`);
        const total = await s.shownCount();
        if (!total) { c.fail(`Lab-grown fancy ${col} shows 0 results`); out.push(`${col} 0`); continue; }
        const cards = await scrollAll(page, s, Math.min(600, total + 24));
        c.check(cards.length === total, `Lab-grown ${col}: "${nf(total)} Results" but ${cards.length} cards load`);
        out.push(`${col} ${nf(total)}/${cards.length}`);
      }
      c.actual = `Count / cards loaded: ${out.join(', ')}.`;
    }, [], 900_000);

    await suite.run('LG-05', page, async c => {
      await s.open(c, NAT);
      await s.shape('Oval', c);
      const n1 = await s.search(c, undefined, 'pressing Search on Natural with Oval');
      const flip = async (tab: 'labgrown' | 'natural') => {
        // the tabs sit on the search form: from the results, Modify Search brings the form back
        if (!(await isVisible(page.locator(`#vdbrb_${tab}_tab`)))) { c.step('Click Modify Search'); await page.locator('a.vdb-modify-search').locator('visible=true').first().click().catch(() => {}); await page.waitForTimeout(1500); }
        c.step(`Click the ${tab === 'labgrown' ? 'Lab-Grown' : 'Natural'} tab`);
        await tap(page.locator(`#vdbrb_${tab}_tab`), `the ${tab} tab`);
        await page.waitForURL(u => tab === 'labgrown' ? /Lab_grown/i.test(u.href) : !/Lab_grown/i.test(u.href), { timeout: 20_000 }).catch(() => {});
        await must(visible(page.locator('a.vdb-search-diamond-data-wrap'), 30_000), 'see the search form');
        await page.waitForTimeout(1500);
        const heading = await page.getByText(tab === 'labgrown' ? /Lab-Grown Diamonds Search/i : /Natural Diamonds Search/i).locator('visible=true').count();
        const oval = await s.shapeActive('Oval');
        const r = await s.search(c, undefined, `pressing Search on ${tab}`);
        return { heading: heading > 0, url: page.url(), oval, r };
      };
      const lab = await flip('labgrown');
      c.check(lab.heading, 'The heading did not switch to "Lab-Grown Diamonds Search"');
      c.check(/Lab_grown/i.test(lab.url), 'The page address did not switch to lab-grown');
      c.check(!lab.oval, 'The Oval shape chosen on Natural is still selected on Lab-Grown');
      c.check(lab.r.items.every(d => d.lab_grown !== false), 'Natural diamonds appear after switching to Lab-Grown');
      const nat = await flip('natural');
      c.check(nat.heading, 'The heading did not switch back to "Natural Diamonds Search"');
      c.check(!/Lab_grown/i.test(nat.url), 'The page address still says lab-grown after switching back');
      c.check(nat.r.items.every(d => d.lab_grown !== true), 'Lab-grown diamonds appear after switching back to Natural');
      c.actual = `Natural Oval ${nf(n1.total)} → Lab-Grown ${nf(lab.r.total)} (Oval ${lab.oval ? 'still selected' : 'not carried over'}) → Natural ${nf(nat.r.total)}; heading and address switched each time.`;
    });

    await suite.run('LG-06', page, async c => {
      const want = ['Round', 'Princess', 'Cushion', 'Emerald', 'Oval', 'Heart'];
      const links = await headerLinksOf(page, cfg);
      const out: string[] = [];
      for (const sh of want) {
        const l = links.find(x => x.label === sh && /search-filters/.test(x.href) && /Lab_grown/i.test(x.href));
        const url = l?.href ?? `${cfg.baseUrl}apps/vdb-app/search-filters?diamondSearchType=Lab_grown_Diamond&structure=new&shapes=${sh}`;
        const auto = await openSearched(page, cfg, s, c, url, `lab-grown ${sh} deeplink`);
        c.check(auto, `The lab-grown ${sh} link does not search by itself when it opens`);
        const cards = await s.cards();
        if (!cards.length) { c.fail(`Lab-grown ${sh} shows no diamonds`); continue; }
        const b = bad(s, cards, (k, d) => sameShape(d?.shape ?? k.shape, sh));
        c.check(!b.length, `Lab-grown ${sh}: ${b.length} of ${cards.length} cards are another shape (${names(b)})`);
        out.push(`${sh} ${cards.length - b.length}/${cards.length}`);
      }
      c.actual = `Each link searches on load; cards matching: ${out.join(', ')}.`;
    }, [], 300_000);

    await suite.run('LG-07', page, async c => {
      const shape = shuffle(SHAPES)[0];
      await s.open(c, LAB);
      await s.shape(shape, c);
      await s.search(c, undefined, `pressing Search with ${shape} (picked at random)`);
      const cards = await scrollAll(page, s, 48);
      const k = freshCard(s, picks, 'labgrown', cards, c);
      if (!k) { c.blocked(`No lab-grown ${shape} diamonds to add`); return; }
      picks.record('labgrown', s.byId.get(k.id)?.stock_num ?? k.id, 'LG-07', { label: k.name });
      await page.evaluate(id => document.querySelector(`.vdb-search-result-block[data-prids="${id}"]`)?.scrollIntoView({ block: 'center' }), k.id);
      await s.openDetail(k, c);
      const p = await readPanel(page);
      c.step('Click Add To Cart');
      await tap(page.locator('button.vdb-addbutton'), '"Add To Cart"');
      await page.waitForURL(/\/cart/, { timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(2000);
      const cart = await cartJson(page);
      if (!cart) throw new StepError('Could not read the cart');
      const line = cart.items.find(i => (p.stock && i.sku.endsWith(p.stock)) || i.title.replace(/\s+/g, ' ').startsWith(k.name));
      if (!c.check(!!line, `The cart does not contain the lab-grown ${k.name} (${p.stock})`)) return;
      const price = line!.final_line_price / 100 / (line!.quantity || 1);
      c.check(Math.abs(price - (p.price ?? 0)) < 0.01, `The cart price ${fmt$(price)} differs from the detail ${fmt$(p.price)}`);
      c.actual = `${k.name} (${p.stock}, random ${shape}) in the cart as "${line!.title}" at ${fmt$(price)}, same as the detail.`;
    });

    await suite.run('LG-08', page, async c => {
      await s.open(c, LAB);
      c.step('Choose every fancy colour');
      for (const col of FANCY) await page.locator('a.vdbrb_list_item_a_fancy_color_style', { hasText: new RegExp(`^\\s*${col}\\s*$`) }).locator('visible=true').first().click().catch(() => {});
      const r = await s.search(c, undefined, 'pressing Search for fancy lab-grown');
      const total = r.total ?? 0;
      if (!total) { c.fail('Fancy lab-grown shows 0 results'); return; }
      const cards = await scrollAll(page, s, Math.min(1200, total + 24));
      const ids = new Set(cards.map(k => k.id));
      c.check(ids.size === total, `"${nf(total)} Results" but ${ids.size} different cards load across all pages${cards.length !== ids.size ? ` (${cards.length - ids.size} shown twice)` : ''}`);
      c.actual = `"${nf(total)} Results"; ${ids.size} cards loaded by scrolling to the end.`;
    }, [], 900_000);
  } finally { await ctx.close().catch(() => {}); }
}

export const DIAMOND_GROUPS = {
  filters: ['ND-01', 'ND-02', 'ND-03', 'ND-04', 'ND-05', 'ND-06', 'ND-07', 'ND-10'],
  results: ['ND-08', 'ND-09', 'ND-11', 'ND-12'],
  lab: ['LG-01', 'LG-02', 'LG-03', 'LG-04', 'LG-05', 'LG-06', 'LG-07', 'LG-08'],
};
void CL; void CO;
