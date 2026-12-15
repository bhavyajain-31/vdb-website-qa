// Phase 3 · Cross-cutting (XC-01 … XC-06). XC-01 opens Shopify checkout and STOPS there: nothing is typed, no order is placed.
import type { Browser, BrowserContext, Page } from 'playwright';
import type { Config } from '../config.js';
import { Case, StepError, fmt$, forgetFilters, isVisible, list, money, must, recordPerf, visible } from '../journeys/harness.js';
import { DS } from '../journeys/diamond.js';
import { GS } from '../journeys/gemstone.js';
import { E2E } from './catalog.js';
import { tap, E2ESuite, RB, cartJson, e2eContext, headerLinksOf, nf, open, pickSetting, rbWait, settingFirstWithRetry, timeTo, visibleLinks } from './common.js';
import { brandOfRun } from './ring.js';
import { shuffle, type Picks } from './picks.js';

const NAT = 'apps/vdb-app/search-filters?structure=new';
const LAB = 'apps/vdb-app/search-filters?structure=new&diamondSearchType=Lab_grown_Diamond';
const CFG_PDP = 'products/configure-engagement-ring?stock_num=SG-SL1009-RD-14W-14W&vendor_id=240081';

/** Adds one random diamond (natural or lab-grown) not tested in 7 days; returns its stock number. */
async function addDiamond(page: Page, cfg: Config, c: Case, picks: Picks, lab: boolean) {
  const s = new DS(page, cfg);
  await s.open(c, lab ? LAB : NAT);
  const shape = shuffle(['Round', 'Oval', 'Pear', 'Emerald', 'Princess', 'Heart'])[0];
  await s.shape(shape, c);
  await s.search(c, undefined, `pressing Search with ${shape}`);
  const cards = await s.cards();
  const kind = lab ? 'labgrown' : 'diamond';
  const k = picks.choose(kind, cards, x => s.byId.get(x.id)?.stock_num ?? x.id).item;
  if (!k) throw new StepError(`No ${lab ? 'lab-grown' : 'natural'} ${shape} diamonds to add`);
  const stock = s.byId.get(k.id)?.stock_num ?? k.id;
  picks.record(kind, stock, c.def.id, { label: k.name });
  await s.openDetail(k, c);
  c.step(`Add ${k.name} to the cart`);
  await tap(page.locator('button.vdb-addbutton'), '"Add To Cart"');
  await page.waitForURL(/\/cart/, { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(2000);
  return `${lab ? 'lab-grown' : 'natural'} ${k.name} (${stock})`;
}

async function addGem(page: Page, cfg: Config, c: Case, picks: Picks) {
  const g = new GS(page, cfg);
  const type = shuffle(['Ruby', 'Sapphire', 'Emerald', 'Aquamarine'])[0];
  await forgetFilters(page);
  await open(page, cfg, `apps/vdb-app/gemstone?&gem_type=${type}`, c, `gemstones ${type}`);
  await g.waitCount('opening the gemstones');
  await page.waitForTimeout(1500);
  const cards = await g.cards();
  const k = picks.choose('gemstone', cards, x => g.byId.get(x.id)?.stock_num ?? x.id).item;
  if (!k) throw new StepError(`No ${type} gemstones to add`);
  const stock = g.byId.get(k.id)?.stock_num ?? k.id;
  picks.record('gemstone', stock, c.def.id, { label: k.name });
  await must(page.locator(`.vdbgs-get_show_pro_data[data-prids="${k.id}"] .vdb-gem-product-img-link`).first().click({ timeout: 10_000 }), `open "${k.name}"`);
  await must(visible(page.locator('#vdbgs_add_to_cart_btn'), 20_000), 'see the gemstone detail');
  c.step(`Add ${k.name} to the cart`);
  await page.locator('#vdbgs_add_to_cart_btn').locator('visible=true').first().click();
  await page.waitForURL(/\/cart/, { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(2000);
  return `gemstone ${k.name} (${stock})`;
}

async function addConfigured(page: Page, cfg: Config, c: Case) {
  await forgetFilters(page);
  await open(page, cfg, CFG_PDP, c, 'a configurable ring');
  await must(visible(page.locator('button.vdb-spjc-btn-cart'), 30_000), 'see the configurator');
  await page.waitForTimeout(1500);
  const stock = (await page.locator('.vdb-spjc-config-panel__stock').first().innerText().catch(() => '')).replace(/^Stock #\s*/i, '').trim();
  const before = (await cartJson(page))?.item_count ?? 0;
  c.step('Add the configured ring to the cart');
  await page.locator('button.vdb-spjc-btn-cart').locator('visible=true').first().click();
  for (let k = 0; k < 10 && ((await cartJson(page))?.item_count ?? 0) <= before; k++) await page.waitForTimeout(1500);
  return `configured ring ${stock}`;
}

/** XC-01: one item from each app → cart → change a quantity → remove one → Checkout opens with the rest. Stops there. */
export async function crossCart(browser: Browser, cfg: Config, suite: E2ESuite, picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  try {
    await suite.run('XC-01', page, async c => {
      const added: string[] = [], failed: string[] = [];
      const add = async (what: string, fn: () => Promise<string>) => { try { added.push(await fn()); } catch (e) { failed.push(`${what}: ${(e as Error).message.split('\n')[0]}`); } };
      await add('ring (Ring Creator)', async () => {
        const brand = brandOfRun(picks);
        const p = await pickSetting(ctx, cfg, picks, brand);
        if (!p.row) throw new StepError(`no ${brand} setting found`);
        const r = await settingFirstWithRetry(page, cfg, c, picks, p.row, async avoid => (await pickSetting(ctx, cfg, picks, brand, undefined, undefined, avoid)).row);
        return `ring ${r.setting?.stock} + ${r.stone?.stock}`;
      });
      await add('natural diamond', () => addDiamond(page, cfg, c, picks, false));
      await add('lab-grown diamond', () => addDiamond(page, cfg, c, picks, true));
      await add('gemstone', () => addGem(page, cfg, c, picks));
      await add('configured ring', () => addConfigured(page, cfg, c));
      c.check(!failed.length, `Could not add every item: ${failed.join('; ')}`);
      await open(page, cfg, 'cart', c, 'the cart');
      let cart = await cartJson(page);
      if (!cart || !cart.items.length) throw new StepError('The cart is empty after adding the items');
      const pageTotal = async () => money(await page.locator('.totals__total-value, .totals__subtotal-value').first().innerText().catch(() => ''));
      const sumLines = (x: NonNullable<typeof cart>) => x.items.reduce((s, i) => s + i.final_line_price, 0) / 100;
      c.check(Math.abs(sumLines(cart) - cart.total_price / 100) < 0.01, `The cart total ${fmt$(cart.total_price / 100)} is not the sum of its lines ${fmt$(sumLines(cart))}`);
      const t0 = await pageTotal();
      c.check(t0 != null && Math.abs(t0 - cart.total_price / 100) < 0.01, `The cart page shows ${fmt$(t0)} but the cart holds ${fmt$(cart.total_price / 100)}`);
      // quantity: the configured ring can be bought twice (diamonds and gemstones are one of a kind)
      const lines = page.locator('.cart-item');
      const n = await lines.count();
      let qtyNote = 'no line allowed a second piece';
      for (let i = 0; i < n; i++) {
        const plus = lines.nth(i).locator('button[name="plus"]');
        if (!(await plus.isEnabled().catch(() => false))) continue;
        const key = await lines.nth(i).getAttribute('id').catch(() => '');
        const beforeQty = cart.items.reduce((s, x) => s + x.quantity, 0);
        c.step(`Press + on cart line ${i + 1}`);
        await plus.click().catch(() => {});
        await page.waitForTimeout(3000);
        const after = await cartJson(page);
        if (after && after.items.reduce((s, x) => s + x.quantity, 0) > beforeQty) {
          cart = after;
          const t1 = await pageTotal();
          c.check(Math.abs(sumLines(cart) - cart.total_price / 100) < 0.01, 'The cart total did not recalculate after changing a quantity');
          c.check(t1 != null && Math.abs(t1 - cart.total_price / 100) < 0.01, `After changing a quantity the page shows ${fmt$(t1)} but the cart holds ${fmt$(cart.total_price / 100)}`);
          qtyNote = `line ${i + 1} quantity raised (total ${fmt$(cart.total_price / 100)})`;
          break;
        }
        void key;
      }
      const countBefore = cart.item_count;
      c.step('Remove one item');
      await must(page.locator('cart-remove-button a, cart-remove-button button, .cart-item__remove').last().click(), 'remove a cart line');
      await page.waitForTimeout(3500);
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      cart = await cartJson(page);
      for (let k = 0; k < 8 && (!cart || cart.item_count >= countBefore); k++) { await page.waitForTimeout(1500); cart = (await cartJson(page)) ?? cart; }
      if (!cart) throw new StepError('Could not read the cart after removing an item');
      c.check(cart.item_count < countBefore, `Removing an item did not change the cart (${countBefore} → ${cart.item_count})`);
      const t2 = await pageTotal();
      c.check(t2 != null && Math.abs(t2 - cart.total_price / 100) < 0.01, `After removing an item the page shows ${fmt$(t2)} but the cart holds ${fmt$(cart.total_price / 100)}`);
      const remaining = cart.items.length;
      c.step('Click Checkout (the test stops on the checkout page: nothing is typed, no order is placed)');
      const go = page.locator('button[name="checkout"], #checkout').locator('visible=true').first();
      await must(go.click(), 'click Checkout');
      const opened = await page.waitForURL(u => /\/checkouts?\//.test(u.pathname) || /authentication|account\/login/.test(u.href), { timeout: 45_000 }).then(() => /\/checkouts?\//.test(page.url())).catch(() => false);
      if (/shopify\.com\/authentication|account\/login/.test(page.url())) {
        c.fail('Checkout does not open: the shopper is sent to a Shopify sign-in page first (the store requires a customer account to check out)');
        c.actual = `Added ${added.length} items (${added.join('; ')}); totals add up; ${qtyNote}; removed one (${countBefore} → ${cart.item_count} pieces); Checkout opened a Shopify sign-in page. Stopped there: nothing typed, no order placed.`;
        await page.goto(cfg.baseUrl, { waitUntil: 'commit', timeout: 30_000 }).catch(() => {});
        return;
      }
      if (!c.check(opened, `Checkout did not open (still on ${page.url().replace(cfg.baseUrl, '/')})`)) return;
      await page.waitForTimeout(4000);
      const summary = await page.locator('body').innerText().catch(() => '');
      const shownTitles = cart.items.filter(i => summary.includes(i.title.split(' - ')[0].slice(0, 25)));
      c.check(shownTitles.length === remaining, `Checkout shows ${shownTitles.length} of the ${remaining} cart items (missing: ${list(cart.items.filter(i => !shownTitles.includes(i)).map(i => i.title))})`);
      c.actual = `Added ${added.length} items (${added.join('; ')}); totals add up; ${qtyNote}; removed one (${countBefore} → ${cart.item_count} pieces); Shopify checkout opened with the ${remaining} remaining items. Stopped there: no order placed.`;
      // leave checkout straight away (the cart belongs to this test session and is discarded with it)
      await page.goto(cfg.baseUrl, { waitUntil: 'commit', timeout: 30_000 }).catch(() => {});
    }, [], 900_000);
  } finally { await ctx.close().catch(() => {}); }
}

/** The page under a deeplink is the right app (its own element is on screen). */
async function appOnPage(page: Page, path: string): Promise<string | null> {
  const checks: [RegExp, string, string][] = [
    [/ring-creator/, 'a[href*="rb-stone-details"], a[href*="rb-setting-details"], a.vdbrb-setting-btn, a.vdb-rc-setting-pdp__select-btn, #webgl_vdb_canvas, canvas', 'Ring Creator'],
    [/vdb-app\/search-filters/, 'a.vdb-search-diamond-data-wrap, .vdb-search-result-block', 'Diamond Search'],
    [/vdb-app\/gemstone/, '.vdbgs_search_diamond_count, .vdbgs-get_show_pro_data', 'Gemstone Search'],
    [/configure/, '.vdb-spjc-collection-title, .vdb-spjc-config-panel__price, a.vdb-spjc-product-card-link', 'Jewelry configurator'],
  ];
  const ch = checks.find(([re]) => re.test(path));
  if (!ch) return 'page';
  const ok = await page.waitForFunction(s => [...document.querySelectorAll(s)].some(e => (e as HTMLElement).offsetWidth > 0), ch[1], { timeout: 30_000 }).then(() => true).catch(() => false);
  return ok ? ch[2] : null;
}

/** XC-02, XC-04, XC-05: deeplinks from the menus, page speed per app, media health. */
export async function crossChecks(browser: Browser, cfg: Config, suite: E2ESuite, _picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  try {
    await suite.run('XC-02', page, async c => {
      await open(page, cfg, cfg.baseUrl, c, 'the homepage');
      const header = await headerLinksOf(page, cfg);
      const footer = await page.$$eval('footer a[href]', as => as.map(a => ({ label: (a.textContent ?? '').replace(/\s+/g, ' ').trim(), href: (a as HTMLAnchorElement).href })));
      const all = [...header.map(l => ({ ...l, where: 'header / mega menu' })), ...footer.map(l => ({ ...l, where: 'footer' }))]
        .filter(l => l.href.startsWith(cfg.baseUrl) && /\/apps\/|configure/.test(l.href));
      const uniq = [...new Map(all.map(l => [l.href, l])).values()];
      if (!uniq.length) throw new StepError('No app links were found in the header, mega menu or footer');
      const bad: string[] = [];
      for (const l of uniq) {
        c.step(`${l.where} › ${l.label || l.href}`);
        await forgetFilters(page);
        const g = await open(page, cfg, l.href, undefined, `"${l.label}"`).catch(e => ({ error: (e as Error).message, status: undefined as number | undefined }));
        const want = new URL(l.href), got = new URL(page.url());
        if ((g as any).error || ((g as any).status ?? 200) >= 400) { bad.push(`${l.label}: ${(g as any).error ?? 'HTTP ' + (g as any).status}`); continue; }
        if (got.pathname === '/' && want.pathname !== '/') { bad.push(`${l.label}: sent to the homepage`); continue; }
        if (got.pathname !== want.pathname) { bad.push(`${l.label}: opens ${got.pathname} instead of ${want.pathname}`); continue; }
        // the filter a link pre-sets (shape, colour, type, brand, style, metal, sort); full-range defaults such as carat 0–7 do not count
        const FILTERS = /^(shapes?|fancy|diamondSearchType|diamond_type|gem_type|gem_type_pair|brands|ring_style|metal_type|metal|jewelry_type|sort_by|color_type|stock_num|ring_stock_num)$/;
        const lost = [...want.searchParams.keys()].filter(k => FILTERS.test(k) && got.searchParams.get(k) !== want.searchParams.get(k));
        if (lost.length) { bad.push(`${l.label}: the pre-set filter ${lost.map(k => `${k}=${want.searchParams.get(k)}`).join(', ')} is lost (${got.pathname}${got.search})`); continue; }
        const app = await appOnPage(page, want.pathname);
        if (!app) bad.push(`${l.label}: the app did not appear on ${want.pathname}`);
      }
      c.check(!bad.length, `${bad.length} of ${uniq.length} menu links do not open their app correctly: ${list(bad, 6)}`);
      c.actual = `${uniq.length} app links from the header, mega menu and footer: ${uniq.length - bad.length} open the right app with their filter (HTTP 200, no redirect to home).`;
    }, [], 900_000);

    await suite.run('XC-04', page, async c => {
      const starts: { name: string; url: string; sel: string; search?: boolean }[] = [
        { name: 'Ring Creator (setting list)', url: `${RB}rb-setting-list?in_journey=true&jewelry_type=ring&view_type=grid`, sel: 'a[href*="rb-setting-details"]' },
        { name: 'Natural diamond search', url: NAT, sel: '.vdb-search-result-block', search: true },
        { name: 'Lab-grown diamond search', url: LAB, sel: '.vdb-search-result-block', search: true },
        { name: 'Gemstone search', url: 'apps/vdb-app/gemstone', sel: '.vdbgs-get_show_pro_data' },
        { name: 'Jewelry configurator', url: 'collections/configure-diamond-rings', sel: 'a.vdb-spjc-product-card-link' },
      ];
      const out: string[] = [];
      for (const st of starts) {
        await forgetFilters(page);
        c.step(`Open ${st.name} and time the first result card`);
        const t0 = Date.now();
        await page.goto(cfg.baseUrl + st.url, { waitUntil: 'commit', timeout: 60_000 }).catch(() => {});
        if (st.search) {
          await page.locator('a.vdb-search-diamond-data-wrap').locator('visible=true').first().waitFor({ timeout: 45_000 }).catch(() => {});
          await page.waitForTimeout(1200);
          await page.locator('a.vdb-search-diamond-data-wrap').locator('visible=true').first().click().catch(() => {});
        }
        const ms = await timeTo(page, st.sel, t0, 45_000);
        recordPerf(page, { kind: 'Results shown', url: '/' + st.url, name: `${st.name} – first result card`, ms: ms ?? 45_000, ok: ms != null });
        if (ms == null || ms > 30_000) c.fail(`${st.name}: the first result card ${ms == null ? 'did not appear within 45 s' : `took ${(ms / 1000).toFixed(1)} s`} (over 30 s is a failure)`);
        else if (ms > 5000) c.warn(`${st.name}: the first result card took ${(ms / 1000).toFixed(1)} s (proposed target 5 s${st.search ? ', including the wait for the search form and pressing Search' : ''})`);
        out.push(`${st.name} ${ms == null ? '>45' : (ms / 1000).toFixed(1)} s`);
      }
      c.actual = `Time to the first result card: ${out.join('; ')}.`;
    }, [], 480_000);

    await suite.run('XC-05', page, async c => {
      const media: { app: string; stock: string; kind: 'image' | 'video'; url: string }[] = [];
      const take = (app: string, rows: any[], n = 20) => {
        for (const r of shuffle(rows).slice(0, n)) {
          const stock = String(r.stock_num ?? r.id);
          if (r.image_url) media.push({ app, stock, kind: 'image', url: r.image_url });
          if (r.video_url) media.push({ app, stock, kind: 'video', url: r.video_url });
        }
      };
      // Ring Creator stones and settings: random pages of the lists
      for (const [app, kind, url] of [['Ring Creator stones', 'stone', `${RB}rb-stone-list?in_journey=true&diamond_type=natural&view_type=grid`], ['Ring Creator settings', 'setting', `${RB}rb-setting-list?in_journey=true&jewelry_type=ring&view_type=grid`]] as const) {
        await forgetFilters(page);
        let rows = await rbWait(page, kind, () => open(page, cfg, url, c, app));
        const pages = Math.max(1, ...(await page.$$eval('#vdbrb_pagination_block a', as => as.map(a => Number((a as HTMLElement).innerText.replace(/,/g, ''))).filter(n => !isNaN(n)))));
        const pg = 1 + Math.floor(Math.random() * Math.min(pages, 50));
        if (pg > 1) {
          const lnk = page.locator('#vdbrb_pagination_block a', { hasText: new RegExp(`^\\s*${pg}\\s*$`) }).first();
          if (await lnk.count()) rows = rows.concat(await rbWait(page, kind, () => lnk.click()));
        }
        take(app, rows);
      }
      // diamond searches (natural and lab-grown)
      for (const [app, url] of [['Natural diamonds', NAT], ['Lab-grown diamonds', LAB]] as const) {
        const s = new DS(page, cfg);
        await s.open(c, url);
        await s.shape(shuffle(['Round', 'Oval', 'Pear', 'Emerald', 'Heart'])[0], c);
        await s.search(c);
        take(app, [...s.byId.values()]);
      }
      // gemstones
      { const g = new GS(page, cfg); await forgetFilters(page); await open(page, cfg, 'apps/vdb-app/gemstone', c, 'Gemstones'); await g.waitCount('opening gemstones'); await page.waitForTimeout(1500); take('Gemstones', [...g.byId.values()]); }
      // configurator pictures
      await forgetFilters(page);
      await open(page, cfg, 'collections/configure-diamond-rings', c, 'Configure Engagement Rings');
      await page.waitForFunction(() => document.querySelectorAll('a.vdb-spjc-product-card-link img').length > 0, null, { timeout: 45_000 }).catch(() => {});
      const cfgImgs = await page.$$eval('a.vdb-spjc-product-card-link', as => as.map(a => ({ stock: new URL((a as HTMLAnchorElement).href).searchParams.get('stock_num') ?? '', url: (a.querySelector('img') as HTMLImageElement | null)?.currentSrc || (a.querySelector('img') as HTMLImageElement | null)?.src || '' })));
      for (const x of shuffle(cfgImgs).slice(0, 20)) if (x.url) media.push({ app: 'Configurator', stock: x.stock, kind: 'image', url: x.url });
      c.step(`Request ${media.length} picture and video addresses`);
      const fails: typeof media & { status: number }[] = [] as any;
      const queue = [...media];
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (let m = queue.shift(); m; m = queue.shift()) {
          const status = await ctx.request.get(m.url, { timeout: 25_000, maxRedirects: 5 }).then(r => r.status()).catch(() => -1);
          if (status !== 200) (fails as any[]).push({ ...m, status });
        }
      }));
      const byApp = [...new Set(media.map(m => m.app))].map(a => `${a} ${media.filter(m => m.app === a).length}`);
      const vids = (fails as any[]).filter(f => f.kind === 'video');
      const imgs = (fails as any[]).filter(f => f.kind === 'image');
      c.check(!imgs.length, `${imgs.length} pictures do not return 200: ${list(imgs.map(f => `${f.app} ${f.stock} (${f.status < 0 ? 'no answer' : f.status})`), 5)}`);
      c.check(!vids.length, `${vids.length} videos do not return 200: ${list(vids.map(f => `${f.app} ${f.stock} (${f.status < 0 ? 'no answer' : f.status})`), 8)}`);
      c.actual = `Checked ${media.length} addresses (${byApp.join(', ')}): ${media.length - (fails as any[]).length} return 200${vids.length ? `; failing videos by stock number: ${vids.map(v => v.stock).join(', ')}` : ''}.`;
    }, [], 600_000);
  } finally { await ctx.close().catch(() => {}); }
}

/** XC-06: phone screen 375 × 812 for RC-02, ND-03, GS-01, CF-05. */
export async function crossMobile(browser: Browser, cfg: Config, suite: E2ESuite, _picks: Picks) {
  const mcfg = { ...cfg, viewport: 'mobile' as const };
  const ctx: BrowserContext = await e2eContext(browser, mcfg);
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    await suite.run('XC-06', page, async c => {
      const out: string[] = [];
      const fits = async (where: string) => {
        const w = await page.evaluate(() => {
          const iw = Math.min(window.innerWidth, 375);
          const wide = [...document.querySelectorAll('#MainContent *, body > *')].filter(e => (e as HTMLElement).offsetWidth > 0 && e.getBoundingClientRect().right > iw + 4 && !e.closest('[style*="overflow: hidden"], .announcement-bar-section'))
            .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0] as HTMLElement | undefined;
          return { sw: document.documentElement.scrollWidth, iw, el: wide ? `${wide.tagName.toLowerCase()}.${String(wide.className).split(' ').slice(0, 2).join('.')}` : '' };
        });
        c.check(w.sw <= w.iw + 2, `${where}: the page scrolls sideways on a 375 px screen (${w.sw} px wide${w.el ? `; widest element ${w.el}` : ''})`);
      };
      const onScreen = async (sel: string, where: string) => { const b = await page.locator(sel).locator('visible=true').first().boundingBox().catch(() => null); c.check(!!b && b.x >= 0 && b.x + b.width <= 377, `${where}: Add to Cart is ${b ? 'partly off screen' : 'not shown'} (needs sideways scrolling)`); };
      const drawer = async (trigger: string, where: string) => {
        const t = page.locator(trigger).locator('visible=true').first();
        if (!(await t.count())) { c.fail(`${where}: no filter button on a phone screen`); return; }
        await t.click().catch(() => {});
        await page.waitForTimeout(1500);
        const d = await page.evaluate(() => [...document.querySelectorAll('[class*=drawer], [class*=modal], [class*=offcanvas], [class*=filter-panel]')].filter(e => { const r = e.getBoundingClientRect(); return (e as HTMLElement).offsetWidth > 0 && r.width >= innerWidth * 0.8 && r.height >= innerHeight * 0.5 && /fixed|absolute/.test(getComputedStyle(e).position); }).length);
        c.check(d > 0, `${where}: the filters do not open as a drawer on a phone`);
        await page.keyboard.press('Escape').catch(() => {});
        await page.locator('[class*=drawer] [class*=close], [class*=modal] [class*=close]').locator('visible=true').first().click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(800);
      };
      // RC-02 on a phone: setting list (filters as a drawer), a setting page (Add to Cart reachable)
      await forgetFilters(page);
      await rbWait(page, 'setting', () => open(page, cfg, `${RB}rb-setting-list?in_journey=true&jewelry_type=ring&view_type=grid`, c, 'the setting list on a phone'));
      await fits('Setting list');
      await drawer('button.vdb-rc-filter-bar__all-filters, button[class*=all-filters], button[class*=filter-toggle]', 'Setting list');
      const s0 = (await visibleLinks(page, 'rb-setting-details'))[0];
      if (s0) {
        await open(page, cfg, s0.href, c, 'a setting on a phone');
        await page.waitForTimeout(2000);
        await fits('Setting page');
        await onScreen('a.vdb-rc-setting-pdp__select-btn, button.vdb-rc-setting-pdp__cart-btn', 'Setting page');
      } else c.fail('The setting list shows no settings on a phone');
      out.push('Ring Creator');
      // ND-03 on a phone: Oval search, sort options below the header
      // on a phone the shape tiles sit in a sliding row: open the Oval search from its address, as the menu's shape links do
      const s = new DS(page, mcfg);
      await forgetFilters(page);
      const auto = page.waitForResponse(r => /search-filters\.php/.test(r.url()) && /page_number=1(&|$)/.test(r.request().postData() ?? ''), { timeout: 25_000 }).catch(() => null);
      await open(page, cfg, `${NAT}&shapes=Oval`, c, 'Diamond Search (Oval) on a phone');
      if (!(await auto)) await s.search(c, undefined, 'pressing Search');
      await page.waitForTimeout(1500);
      // on a phone the result count can sit in a collapsed bar: the cards shown count too
      const r = { total: (await s.shownCount()) ?? (await s.cards()).length };
      c.check((r.total ?? 0) > 0 || (await s.cards()).length > 0, 'Diamond Search (Oval) shows no results on a phone');
      await fits('Diamond Search');
      await page.getByText('Sort', { exact: true }).locator('visible=true').first().click().catch(() => {});
      await page.waitForTimeout(1000);
      const overlap = await page.evaluate(() => {
        const h = document.querySelector('header, .header-wrapper, sticky-header') as HTMLElement | null;
        if (!h) return null;
        const hb = h.getBoundingClientRect().bottom;
        const opts = [...document.querySelectorAll('a.vdb-available_sorting, .vdb-selected_sorting')].filter(e => (e as HTMLElement).offsetWidth > 0);
        return opts.filter(e => e.getBoundingClientRect().top < hb - 2).map(e => (e as HTMLElement).innerText.trim()).slice(0, 4);
      });
      c.check(!overlap || !overlap.length, `On a phone the sort options sit under the header: ${list(overlap ?? [])}`);
      await page.locator('a.vdb-grid_sort_nav_con_close').locator('visible=true').first().click().catch(() => {});
      out.push(`Diamond Search ${nf(r.total)} Oval`);
      // GS-01 on a phone
      const g = new GS(page, mcfg);
      await forgetFilters(page);
      await open(page, cfg, 'apps/vdb-app/gemstone', c, 'Gemstones on a phone');
      await g.waitCount('opening gemstones on a phone');
      const gc = await g.cards();
      c.check(gc.length > 0, 'Gemstones show no cards on a phone');
      await fits('Gemstones');
      out.push(`Gemstones ${gc.length} cards`);
      // CF-05 on a phone: product page, Add to Cart reachable; collection filters as a drawer
      await forgetFilters(page);
      await open(page, cfg, 'collections/configure-diamond-rings', c, 'Configure Engagement Rings on a phone');
      await page.waitForFunction(() => document.querySelectorAll('a.vdb-spjc-product-card-link').length > 0, null, { timeout: 45_000 }).catch(() => {});
      await fits('Configurator collection');
      await drawer('button.vdb-spjc-filter-btn-label, button.vdb-spjc-filter-icon-btn, button.vdb-spjc-filter-btn', 'Configurator collection');
      await open(page, cfg, 'products/configure-engagement-ring?stock_num=SG-SL1009-OV-14W-14W&vendor_id=240081', c, 'a configurable ring on a phone');
      await must(visible(page.locator('button.vdb-spjc-btn-cart'), 30_000), 'see Add to Cart on the configurable ring');
      await fits('Configurable ring page');
      await onScreen('button.vdb-spjc-btn-cart', 'Configurable ring page');
      out.push('configurator');
      c.actual = `375 × 812: ${out.join(', ')} checked: no sideways scrolling, filters as a drawer, sort options below the header, Add to Cart on screen.`;
    }, [], 420_000);
  } finally { await ctx.close().catch(() => {}); }
}

/** XC-03: the store's own JavaScript errors and failed app requests seen during this run's smoke cases. */
export async function xc03(suite: E2ESuite) {
  const smoke = new Set(E2E.filter(e => e.tag === 'Smoke').map(e => e.id));
  await suite.run('XC-03', null, async c => {
    const ran = [...smoke].filter(id => suite.results.has(id));
    if (!ran.length) { c.blocked('No smoke cases ran in this run, so there were no pages to watch'); return; }
    const errs = suite.errors.filter(e => smoke.has(e.caseId));
    const js = errs.filter(e => e.kind !== 'http'), http = errs.filter(e => e.kind === 'http');
    const fmt = (xs: typeof errs) => list([...new Map(xs.map(e => [`${e.caseId}: ${e.text} ${e.kind === 'http' ? e.url : ''}`.trim(), e])).keys()], 5);
    c.check(!js.length, `${js.length} JavaScript errors from the store's apps during smoke cases: ${fmt(js)}`);
    c.check(!http.length, `${http.length} app requests failed (4xx/5xx) during smoke cases: ${fmt(http)}`);
    c.actual = `Watched ${ran.length} smoke cases (${ran.join(', ')}): ${js.length} app JavaScript errors, ${http.length} failed app requests. Errors from third-party scripts (reCAPTCHA, chat, accessibility widget, Shopify analytics) are not counted.`;
  });
}

export const CROSS_GROUPS = { cart: ['XC-01'], checks: ['XC-02', 'XC-04', 'XC-05'], mobile: ['XC-06'], all: ['XC-01', 'XC-02', 'XC-03', 'XC-04', 'XC-05', 'XC-06'] };
