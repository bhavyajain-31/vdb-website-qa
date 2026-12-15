// Phase 3 · Ring Creator (RC-01 … RC-14). Shopper flows end at the cart; nothing is ordered.
import type { Browser, Page } from 'playwright';
import type { Config } from '../config.js';
import { StepError, fmt$, forgetFilters, isVisible, list, money, must, visible, watchDialogs } from '../journeys/harness.js';
import { tap,
  ALL_STYLES, E2ESuite, RB, cartJson, chooseMetal, chooseSize, e2eContext, mainText, nf, open, pickSetting, rbWait, readDetail, ringLine, sameShape, settingFirstWithRetry,
  NoSettings, settingStockOf, sizeShown, stoneFirst, stoneStockOf, stoneTypeOf, styleMatches, timeTo, visibleLinks, type RingResult,
} from './common.js';
import { VENDORS, type Picks } from './picks.js';

/** Brand whose turn it is this run for the single-journey cases (VDB → MLK → SB → ST, one per run). */
export const brandOfRun = (picks: Picks) => VENDORS[picks.runNumber % VENDORS.length].brand;

const count = async (page: Page) => money(await page.locator('p.vdb-rc-results__count').locator('visible=true').first().innerText().catch(() => ''));

/** RC-01, RC-02, RC-14, RC-12, RC-13: get started, setting-first journey to cart, back from cart, price maths, change and start over. */
export async function ringJourneys(browser: Browser, cfg: Config, suite: E2ESuite, picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  const dialogs = watchDialogs(page);
  try {
    await suite.run('RC-01', page, async c => {
      const t0 = Date.now();
      await open(page, cfg, `${RB}rb-get-started`, c, 'Design Your Ring (get started)');
      const ms = await timeTo(page, 'a.vdbrb-setting-btn, a.vdbrb-stone-btn', t0, 30_000);
      if (!c.check(ms != null, 'The get-started page did not show its options within 30 s')) return;
      const h = (await page.locator('#MainContent h1').first().innerText().catch(() => '')).trim();
      c.check(/design your ring/i.test(h), `The heading is "${h || 'missing'}" instead of "Design Your Ring"`);
      const out: string[] = [];
      for (const [sel, label, kind] of [['a.vdbrb-setting-btn', 'Begin with a Setting', 'setting'], ['a.vdbrb-stone-btn', 'Begin with a Stone', 'stone']] as const) {
        const b = page.locator(sel).locator('visible=true').first();
        if (!c.check(await b.count() > 0 && /begin with/i.test(await b.innerText()), `"${label}" is not shown`)) continue;
        c.step(`Click "${label}"`);
        const rows = await rbWait(page, kind, async () => { await b.click(); await page.waitForURL(new RegExp(`rb-${kind}-list`), { timeout: 30_000 }).catch(() => {}); });
        const shown = (await visibleLinks(page, `rb-${kind}-details`)).length;
        c.check(shown > 0, `"${label}" does not open a list of ${kind}s (${rows.length} sent by the store)`);
        out.push(`"${label}" opens ${shown} ${kind}s`);
        if (kind === 'setting') await open(page, cfg, `${RB}rb-get-started`, undefined, 'get started again');
      }
      c.actual = `"${h}" shown after ${((ms ?? 0) / 1000).toFixed(1)} s; ${out.join('; ')}.`;
    });

    let ring: RingResult | undefined;
    await suite.run('RC-02', page, async c => {
      const brand = brandOfRun(picks);
      const p = await pickSetting(ctx, cfg, picks, brand);
      if (!p.row) { c.blocked(`No ${brand} settings were found to test`); return; }
      if (p.note) c.note(`(${p.note}.)`);
      c.step(`Setting picked at random from ${brand} (${nf(p.total)} settings): ${p.row.short_title} (${p.row.stock_num})`);
      ring = await settingFirstWithRetry(page, cfg, c, picks, p.row, async avoid => (await pickSetting(ctx, cfg, picks, brand, undefined, undefined, avoid)).row, { size: 7, onReview: r => { ring = r; } });
      c.actual = `${brand} setting first: ${ringLine(ring)}.`;
    }, [], 300_000);

    await suite.run('RC-14', page, async c => {
      if (!ring?.reviewUrl) throw new StepError('RC-02 did not reach the cart');
      if (!/\/cart/.test(page.url())) await open(page, cfg, 'cart', c, 'the cart');
      c.step('Press the browser Back button');
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});
      await page.waitForTimeout(4000);
      const t = await mainText(page);
      const onReview = /rb-ring-review/.test(page.url());
      if (!c.check(onReview && /Your Completed Ring/i.test(t), `Back from the cart does not show the completed ring (it shows ${page.url().replace(cfg.baseUrl, '/')})`)) return;
      const stocks = [...t.matchAll(/Stock # (\S+)/g)].map(m => m[1]);
      c.check(!!ring.setting?.stock && stocks.includes(ring.setting.stock), `The setting ${ring.setting?.stock} is no longer in the completed ring (shows ${stocks.join(', ') || 'none'})`);
      c.check(!!ring.stone?.stock && stocks.includes(ring.stone.stock), `The stone ${ring.stone?.stock} is no longer in the completed ring (shows ${stocks.join(', ') || 'none'})`);
      const size = await sizeShown(page);
      c.check(!!size && Number(size) === Number(ring.size), `The ring size went from ${ring.size} to "${size || 'none'}" after Back`);
      c.check(!/error|something went wrong/i.test(t.slice(0, 400)), 'An error is shown after Back');
      c.actual = `Back from the cart reopens the completed ring with ${ring.setting?.stock} + ${ring.stone?.stock}, size ${size || '–'}.`;
    }, ['RC-02']);

    await suite.run('RC-12', page, async c => {
      if (!/rb-ring-review/.test(page.url())) {
        if (!ring?.reviewUrl) throw new StepError('No completed ring to read (RC-02 did not reach it)');
        await open(page, cfg, ring.reviewUrl, c, 'the completed ring');
      }
      const t = await mainText(page);
      const setting = money(t.match(/\$([\d,]+\.\d\d)\s*Setting Price/)?.[1]);
      const stone = money(t.match(/\$([\d,]+\.\d\d)\s*Stone Price/)?.[1]);
      const sub = money(t.match(/Subtotal\s*\$([\d,]+\.\d\d)/)?.[1]);
      if (setting == null || stone == null || sub == null) throw new StepError(`Could not read the prices on the completed ring (setting ${fmt$(setting)}, stone ${fmt$(stone)}, subtotal ${fmt$(sub)})`);
      c.check(Math.abs(setting + stone - sub) < 0.005, `Subtotal ${fmt$(sub)} is not setting + stone (${fmt$(setting)} + ${fmt$(stone)} = ${fmt$(setting + stone)})`);
      c.actual = `Setting ${fmt$(setting)} + stone ${fmt$(stone)} = subtotal ${fmt$(sub)}.`;
    });

    await suite.run('RC-13', page, async c => {
      if (!/rb-ring-review/.test(page.url())) {
        if (!ring?.reviewUrl) throw new StepError('No completed ring to change (RC-02 did not reach it)');
        await open(page, cfg, ring.reviewUrl, c, 'the completed ring');
      }
      const before = new URL(page.url()).searchParams;
      const oldStone = [...before.entries()].find(([k]) => /_stock_num$/.test(k) && k !== 'ring_stock_num');
      const change = page.locator('a.vdb-rc-review-pdp__item-link', { hasText: /^\s*Change\s*$/ }).locator('visible=true');
      if (!c.check(await change.count() >= 2, 'The completed ring has no "Change" link for the stone')) return;
      c.step('Click Change on the stone');
      await rbWait(page, 'stone', () => change.nth(1).click());
      const links = (await visibleLinks(page, 'rb-stone-details')).filter(l => stoneStockOf(l.href) && stoneStockOf(l.href) !== oldStone?.[1]);
      if (!links.length) { c.fail('Change on the stone shows no other stone to choose'); return; }
      const kindOf = (h: string) => (stoneTypeOf(h) === 'labgrown' ? 'labgrown' : stoneTypeOf(h) === 'gemstone' ? 'gemstone' : 'diamond') as 'labgrown' | 'gemstone' | 'diamond';
      const pick = picks.choose(kindOf(links[0].href), links, l => stoneStockOf(l.href)!).item!;
      c.step(`Pick another stone "${pick.text}" (not tested in the last 7 days)`);
      await open(page, cfg, pick.href, undefined, `stone "${pick.text}"`);
      const stone = await readDetail(page);
      picks.record(kindOf(pick.href), stoneStockOf(pick.href)!, c.def.id, { label: stone.title });
      await tap(page.locator('a.vdb-rc-stone-pdp__select-btn'), '"Add to Ring"');
      await page.waitForURL(/rb-ring-review/, { timeout: 30_000 }).catch(() => { throw new StepError('Add to Ring did not return to the completed ring'); });
      await page.waitForTimeout(2500);
      const u = page.url();
      const t = await mainText(page);
      c.check(u.includes(stoneStockOf(pick.href)!), `The page address does not have the new stone ${stoneStockOf(pick.href)}`);
      c.check(!!stone.stock && t.includes(stone.stock), `The summary does not show the new stone ${stone.stock}`);
      if (oldStone) c.check(!u.includes(`=${oldStone[1]}`) && !t.includes(`Stock # ${oldStone[1]}`), `The old stone ${oldStone[1]} is still shown after Change`);
      c.step('Click Start Over and confirm');
      await tap(page.locator('button.vdbrb_start_over_conf_btn'), '"Start Over"');
      const yes = page.locator('button.vdb-rb-conf-yes-start-over').locator('visible=true').first();
      if (await yes.waitFor({ timeout: 5000 }).then(() => true).catch(() => false)) await yes.click();
      await page.waitForURL(u2 => !/rb-ring-review/.test(u2.pathname), { timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(2500);
      const atStart = /rb-get-started/.test(page.url()) || await isVisible(page.locator('a.vdbrb-setting-btn'));
      c.check(atStart, `Start Over does not return to "Design Your Ring" (it shows ${page.url().replace(cfg.baseUrl, '/')})`);
      const left = await page.evaluate(() => Object.keys(localStorage).filter(k => /ring|stone|setting|rb_/i.test(k) && localStorage.getItem(k) && !/\[\]|\{\}|null/.test(localStorage.getItem(k)!)).slice(0, 5)).catch(() => [] as string[]);
      await open(page, cfg, `${RB}rb-setting-list?in_journey=true`, undefined, 'the setting list after Start Over');
      const stillChosen = /Change\s*View/.test(await mainText(page)) || (await page.locator('a.vdb-rc-stepper__completed-link').locator('visible=true').count()) > 0;
      c.check(!stillChosen, `After Start Over the steps still show a chosen ${left.length ? `item (${left.join(', ')})` : 'setting or stone'}`);
      c.actual = `Change: ${oldStone?.[1] ?? 'old stone'} → ${stone.stock} in the address and summary; Start Over ${atStart ? 'returns to Design Your Ring' : 'did not return to the start'}${stillChosen ? '' : ' with nothing selected'}.`;
    });
    void dialogs;
  } finally { await ctx.close().catch(() => {}); }
}

/** RC-03, RC-04, RC-05: stone-first journeys (natural Round to cart, lab-grown and gemstone to the review). */
export async function ringStoneFirst(browser: Browser, cfg: Config, suite: E2ESuite, picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  watchDialogs(page);
  try {
    await suite.run('RC-03', page, async c => {
      const r = await stoneFirst(page, cfg, c, picks, { tab: 'Natural', shape: 'Round' });
      c.check(sameShape(r.stone?.shape, 'Round'), `The stone picked after choosing Round is ${r.stone?.shape}`);
      c.actual = `Stone first (Natural, Round): ${r.settingsOffered} settings offered, all for Round; ${ringLine(r)}.`;
    }, [], 300_000);

    for (const [id, tab, param] of [['RC-04', 'Lab-Grown', 'labgrown'], ['RC-05', 'Gemstones', 'gemstone']] as const) {
      await suite.run(id, page, async c => {
        // a stone of a shape no setting supports cannot go further: note it and try another stone (up to 3)
        let r: RingResult | undefined; const none: string[] = [];
        for (let k = 0; k < 3 && !r; k++) {
          try { r = await stoneFirst(page, cfg, c, picks, { tab, toCart: false, retryNoSettings: true }); } catch (e) { if (e instanceof NoSettings) none.push(e.message.replace(/^No settings are offered for the /, '')); else throw e; }
        }
        if (none.length) c.note(`(No settings are offered for: ${none.join('; ')}.)`);
        if (!r) { c.fail(`No settings are offered for any of the ${tab.toLowerCase()} stones tried: ${none.join('; ')}`); return; }
        c.check(r.stoneParam === param, `The ${tab} tab opened a ${r.stoneParam ?? 'unknown'} stone instead of a ${param} one`);
        const u = new URL(r.reviewUrl ?? page.url());
        c.check(!!u.searchParams.get(`${param}_stock_num`), `The completed ring's address has no ${param} stone (${u.pathname}${u.search})`);
        if (param === 'labgrown') c.check(!u.searchParams.get('natural_stock_num'), 'The lab-grown stone was replaced by a natural stone on the completed ring');
        c.actual = `${tab}: ${r.stone?.title} (${r.stone?.stock}) kept at the setting step (${r.settingsOffered} settings offered) and on the completed ring with ${r.setting?.title}; subtotal ${fmt$(r.sub)}.`;
      }, [], 240_000);
    }
  } finally { await ctx.close().catch(() => {}); }
}

/** RC-06, RC-07, RC-08, RC-09, RC-10: shapes, setting and stone filters, pagination. */
export async function ringLists(browser: Browser, cfg: Config, suite: E2ESuite, _picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  try {
    await suite.run('RC-06', page, async c => {
      await forgetFilters(page);
      await rbWait(page, 'stone', () => open(page, cfg, `${RB}rb-stone-list?in_journey=true&diamond_type=natural&view_type=grid`, c, 'the natural stone list'));
      const shapes = await page.$$eval('button.vdbrb_list_item_a_shape_natural', bs => [...new Set(bs.map(b => (b as HTMLElement).innerText.trim()).filter(Boolean))]);
      if (!shapes.length) throw new StepError('Could not find the shape tiles on the stone list');
      const out: string[] = [], zero: string[] = [], noStock: string[] = [];
      for (const sh of shapes) {
        c.step(`Shape ${sh}: pick a stone and go to the settings`);
        await forgetFilters(page);
        await rbWait(page, 'stone', () => open(page, cfg, `${RB}rb-stone-list?in_journey=true&diamond_type=natural&view_type=grid`, undefined, 'the stone list'));
        const tile = page.locator('button.vdbrb_list_item_a_shape_natural', { hasText: new RegExp(`^\\s*${sh}\\s*$`) }).locator('visible=true').first();
        const stones = await rbWait(page, 'stone', () => tile.click());
        const links = (await visibleLinks(page, 'rb-stone-details')).filter(l => stoneStockOf(l.href));
        if (!links.length) { noStock.push(sh); continue; }
        const l = links[Math.floor(Math.random() * links.length)];
        const u = new URL(l.href);
        const setUrl = `${RB}rb-setting-list?in_journey=true&natural_stock_num=${u.searchParams.get('natural_stock_num')}&stone_reference_id=${u.searchParams.get('stone_reference_id')}`;
        const rows = await rbWait(page, 'setting', () => open(page, cfg, setUrl, undefined, `settings for a ${sh} stone`));
        const n = await count(page) ?? rows.length;
        const stoneShape = stones.find(s => s.stock_num === u.searchParams.get('natural_stock_num'))?.shape ?? sh;
        const wrong = rows.filter(r => r.supported_shapes && !String(r.supported_shapes).split(',').some((x: string) => sameShape(x.trim(), stoneShape)));
        if (!n) zero.push(sh);
        c.check(!wrong.length, `${sh}: ${wrong.length} of ${rows.length} settings listed do not support ${stoneShape} (e.g. ${wrong[0]?.short_title}, supports ${wrong[0]?.supported_shapes})`);
        out.push(`${sh} ${nf(n)}`);
      }
      c.check(!zero.length, `No settings are offered for ${zero.join(', ')} stones (these shapes have stones in stock)`);
      if (noStock.length) c.note(`(No natural stones in stock for ${noStock.join(', ')}, so they could not be checked.)`);
      c.actual = `Settings offered per shape: ${out.join(', ')}.`;
    }, [], 600_000);

    await suite.run('RC-07', page, async c => {
      const base = `${RB}rb-setting-list?in_journey=true&jewelry_type=ring&view_type=grid`;
      await forgetFilters(page);
      await rbWait(page, 'setting', () => open(page, cfg, base, c, 'the setting list'));
      const all = await count(page);
      const out: string[] = [];
      for (const style of ALL_STYLES) {
        await forgetFilters(page);
        await rbWait(page, 'setting', () => open(page, cfg, base, undefined, 'the setting list'));
        c.step(`Click ${style}`);
        const btn = page.locator('button.vdbrb_list_item_a_ring_style', { hasText: new RegExp(`^\\s*${style}\\s*$`) }).locator('visible=true').first();
        const rows = await rbWait(page, 'setting', () => btn.click());
        await page.waitForTimeout(1200);
        const n = await count(page);
        const bad = rows.filter(r => !styleMatches(r.jewelry_style, style));
        if (!n || !rows.length) { c.fail(`${style} shows 0 results`); out.push(`${style} 0`); continue; }
        c.check(n !== all, `The result count stays ${nf(n)} after choosing ${style}`);
        c.check(!bad.length, `${style}: ${bad.length} of ${rows.length} settings shown are another style (e.g. ${bad[0]?.short_title}: ${bad[0]?.jewelry_style})`);
        out.push(`${style} ${nf(n)}`);
      }
      c.actual = `All styles ${nf(all)}; ${out.join(', ')}.`;
    }, [], 420_000);

    await suite.run('RC-08', page, async c => {
      const base = `${RB}rb-setting-list?in_journey=true&jewelry_type=ring&view_type=grid`;
      await forgetFilters(page);
      await rbWait(page, 'setting', () => open(page, cfg, base, c, 'the setting list'));
      const all = await count(page);
      let prev = all;
      const out: string[] = [];
      const trigger = (name: string) => page.locator('button.vdb-rc-setting-plp__dropdown-trigger', { hasText: name }).locator('visible=true').first();
      const chip = async (name: string) => /--active/.test((await trigger(name).getAttribute('class').catch(() => '')) ?? '') || new RegExp(`${name}\\s*:`).test(await trigger(name).innerText().catch(() => ''));
      const step = async (name: string, what: string, act: () => Promise<unknown>, ok: (r: any) => boolean) => {
        c.step(`${name}: ${what}`);
        await trigger(name).click().catch(() => { throw new StepError(`Could not open the ${name} filter`); });
        await page.waitForTimeout(800);
        const rows = await rbWait(page, 'setting', act).catch(() => [] as any[]);
        await page.keyboard.press('Escape').catch(() => {}); await page.mouse.click(5, 650); await page.waitForTimeout(1200);
        const n = await count(page);
        c.check(n != null && prev != null && n < prev, `${name} (${what}) does not narrow the results (${nf(prev)} → ${nf(n)})`);
        c.check(await chip(name), `No chip shows the ${name} filter after choosing ${what}`);
        const bad = rows.filter(r => !ok(r));
        c.check(!bad.length, `${name} ${what}: ${bad.length} of ${rows.length} settings shown do not match (e.g. ${bad[0]?.short_title})`);
        out.push(`${name} ${what}: ${nf(n)}`);
        prev = n;
      };
      await step('Metal Type', '14K Yellow Gold', async () => {
        // all metals start ticked: leave only 14K Yellow Gold
        const labels = page.locator('label.vdbrb_list_item_a_metal_type').locator('visible=true');
        const n = await labels.count();
        for (let i = 0; i < n; i++) { const l = labels.nth(i); const on = await l.locator('input').isChecked().catch(() => false); const want = /14K Yellow Gold/i.test(await l.innerText()); if (on !== want) { await l.click(); await page.waitForTimeout(400); } }
      }, r => /14\s*K/i.test(r.metal ?? r.metals ?? '') && /yellow/i.test(r.metal ?? r.metals ?? ''));
      await step('Price', '$300 – $2,000', async () => {
        for (const [cls, v] of [['vdbrb_ring_min_price', '300'], ['vdbrb_ring_max_price', '2000']]) { const i = page.locator('input.' + cls).locator('visible=true').first(); await i.fill(v); await i.press('Enter'); await page.waitForTimeout(600); }
      }, () => true);
      await step('Supported Shape', 'Oval', async () => { await tap(page.locator('button.vdbrb_list_item_a_supported_shape', { hasText: /^\s*Oval\s*$/ }), '"Oval"'); }, r => !r.supported_shapes || /oval/i.test(r.supported_shapes));
      await step('Brand', 'VDB', async () => { await tap(page.locator('label.vdbrb_list_item_a_brand', { hasText: /^\s*VDB\s*$/ }), '"VDB"'); }, r => String(r.vendor_id) === '240081' || r.brand === 'VDB');
      c.step('Click Reset All');
      await rbWait(page, 'setting', async () => tap(page.locator('button.vdb-rc-reset-all-btn'), '"Reset All"'));
      await page.waitForTimeout(1500);
      const reset = await count(page);
      c.check(reset === all, `Reset All shows ${nf(reset)} results instead of the original ${nf(all)}`);
      c.actual = `Start ${nf(all)}; ${out.join('; ')}; Reset All → ${nf(reset)}.`;
    }, [], 300_000);

    await suite.run('RC-09', page, async c => {
      await forgetFilters(page);
      await rbWait(page, 'stone', () => open(page, cfg, `${RB}rb-stone-list?in_journey=true&diamond_type=natural&view_type=grid`, c, 'the natural stone list'));
      const before = await count(page);
      const dd = (name: string) => page.locator('button.vdb-rc-filter-dropdown__trigger', { hasText: new RegExp(`^\\s*${name}\\s*$`) }).locator('visible=true').first();
      const typeIn = async (cls: string, v: string) => { const i = page.locator('input.' + cls).locator('visible=true').first(); await must(i.fill(v), `type ${v}`); await i.press('Enter'); await page.waitForTimeout(500); };
      let rows: any[] = [];
      const apply = async (name: string, act: () => Promise<unknown>) => {
        c.step(`Set ${name}`);
        await must(dd(name).click(), `open the ${name} filter`); await page.waitForTimeout(700);
        rows = await rbWait(page, 'stone', act).catch(() => rows);
        await page.keyboard.press('Escape').catch(() => {}); await page.mouse.click(5, 650); await page.waitForTimeout(800);
      };
      await apply('Carat', async () => { await typeIn('vdbrb_min_carat_natural_web', '1.00'); await typeIn('vdbrb_max_carat_natural_web', '2.00'); });
      await apply('Clarity', async () => { await tap(page.locator('button.vdbrc_filter_option_btn', { hasText: /^\s*VS1\s*$/ }), '"VS1"'); });
      await apply('Cut', async () => { await tap(page.locator('button.vdbrc_filter_option_btn', { hasText: /^\s*Excellent\s*$/ }), '"Excellent"'); });
      await apply('Price', async () => { await typeIn('vdbrb_min_price_natural_web', '50'); await typeIn('vdbrb_max_price_natural_web', '20000'); });
      await page.waitForTimeout(1500);
      const after = await count(page);
      const url = decodeURIComponent(page.url());
      c.check(after != null && after !== before, `The result count did not change (${nf(before)} → ${nf(after)})`);
      if (!rows.length) { c.blocked(`No stones match 1.00–2.00 ct, VS1, Excellent, $50–$20,000 (${nf(after)} results), so the results could not be checked`); }
      const why = (r: any) => { const ct = Number(r.size), p = Number(r.total_sales_price); return [!(ct >= 1 && ct <= 2) && `carat ${r.size}`, r.clarity !== 'VS1' && `clarity ${r.clarity}`, !/excellent/i.test(r.cut ?? '') && `cut ${r.cut ?? 'none'}`, !(p >= 50 && p <= 20000) && `price ${fmt$(p)}`].filter(Boolean).join(', '); };
      const bad = rows.filter(r => why(r));
      const byFilter = ['carat', 'clarity', 'cut', 'price'].map(k => [k, bad.filter(r => why(r).includes(k)).length] as const).filter(([, n]) => n);
      c.check(!bad.length, `${bad.length} of ${rows.length} stones are outside the filters (${byFilter.map(([k, n]) => `${n} wrong ${k}`).join(', ')}; e.g. ${bad[0]?.stock_num}: ${bad[0] ? why(bad[0]) : ''})`);
      const inUrl = { carat: /min_carat=1|carat_min=1/.test(url), clarity: /VS1/.test(url), cut: /Excellent/i.test(url), price: /min_price=50|price_min=50/.test(url) };
      const missing = Object.entries(inUrl).filter(([, v]) => !v).map(([k]) => k);
      c.check(!missing.length, `These filters are not in the page address: ${missing.join(', ')} (${page.url().replace(cfg.baseUrl, '/')})`);
      c.actual = `${nf(before)} → ${nf(after)} results; ${rows.length - bad.length} of ${rows.length} shown match 1.00–2.00 ct, VS1, Excellent, $50–$20,000${missing.length ? '' : '; all filters in the address'}.`;
    }, [], 240_000);

    await suite.run('RC-10', page, async c => {
      const out: string[] = [];
      for (const [kind, url] of [['stone', `${RB}rb-stone-list?in_journey=true&diamond_type=natural&view_type=grid`], ['setting', `${RB}rb-setting-list?in_journey=true&jewelry_type=ring&view_type=grid`]] as const) {
        await forgetFilters(page);
        const p1 = await rbWait(page, kind, () => open(page, cfg, url, c, `the ${kind} list`));
        const label = await page.locator('.vdb-rb-pagination-results').locator('visible=true').first().innerText().catch(() => '');
        const of = Number(label.replace(/,/g, '').match(/Page\s+\d+\s+of\s+(\d+)/i)?.[1]);
        const last = Math.max(0, ...(await page.$$eval('#vdbrb_pagination_block a', as => as.map(a => Number((a as HTMLElement).innerText.replace(/,/g, '').trim())).filter(n => !isNaN(n)))));
        const total = await count(page);
        c.step(`Go to page 2 of the ${kind}s`);
        const p2 = await rbWait(page, kind, async () => tap(page.locator('#vdbrb_pagination_block a', { hasText: /^\s*2\s*$/ }), 'page "2"'));
        const ids = (rows: any[]) => rows.map(r => String(r.stock_num ?? r.id));
        const a = ids(p1), b = ids(p2);
        const dupIn = (xs: string[]) => [...new Set(xs.filter((x, i) => xs.indexOf(x) !== i))];
        const d1 = dupIn(a), d2 = dupIn(b), across = a.filter(x => b.includes(x));
        c.check(!d1.length, `${kind} list page 1 shows the same stock number more than once: ${list(d1)}`);
        c.check(!d2.length, `${kind} list page 2 shows the same stock number more than once: ${list(d2)}`);
        c.check(!across.length, `${across.length} ${kind}s appear on both page 1 and page 2: ${list(across)}`);
        c.check(!!of && of === last, `The ${kind} list says "Page 1 of ${of || '?'}" but the pager's last page is ${last || '?'}`);
        if (total) c.check(!of || of === Math.ceil(total / 12), `The ${kind} list says ${nf(total)} results (${Math.ceil(total / 12)} pages of 12) but "Page 1 of ${of}"`);
        out.push(`${kind}s: ${nf(total)} results, "Page 1 of ${of}", pager to ${last}, page 1 ${a.length} / page 2 ${b.length} unique`);
      }
      c.actual = out.join('; ') + '.';
    }, [], 240_000);
  } finally { await ctx.close().catch(() => {}); }
}

/** RC-11: ring size required on the completed ring and kept after a setting change (fresh session, nothing remembered). */
export async function ringSize(browser: Browser, cfg: Config, suite: E2ESuite, picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  const dialogs = watchDialogs(page);
  try {
    await suite.run('RC-11', page, async c => {
      const brand = brandOfRun(picks);
      const p0 = await pickSetting(ctx, cfg, picks, brand);
      if (!p0.row) throw new StepError(`No ${brand} setting found to build a ring`);
      const r = await settingFirstWithRetry(page, cfg, c, picks, p0.row, async avoid => (await pickSetting(ctx, cfg, picks, brand, undefined, undefined, avoid)).row, { toCart: false, size: 7 });
      if (!r.reviewUrl || !r.settingRow) throw new StepError('Could not reach a completed ring');
      const out: string[] = [];
      // 1. Add to Cart with no ring size on the completed ring
      c.step('Choose "Select Ring Size" (no size) on the completed ring');
      const tagged = await page.evaluate(() => {
        const sels = [...document.querySelectorAll('select')] as HTMLSelectElement[];
        const sel = sels.find(x => /size/i.test(x.id + ' ' + x.name + ' ' + x.className) && x.offsetWidth > 0)
          ?? sels.find(x => [...x.options].filter(o => /^\d+(\.\d+)?$/.test(o.text.trim())).length > 3);
        if (!sel) return false; sel.setAttribute('data-qa-size', '1'); return true;
      });
      if (!tagged) throw new StepError('Could not find the ring size dropdown on the completed ring');
      await page.locator('select[data-qa-size]').selectOption({ index: 0 }, { force: true, timeout: 10_000 }).catch(() => { throw new StepError('Could not clear the ring size on the completed ring'); });
      await page.waitForTimeout(5000);
      if (!/rb-ring-review/.test(page.url())) {
        c.blocked(`After clearing the ring size on the completed ring, the store left the ring and opened ${page.url().replace(cfg.baseUrl, '/')} (the completed ring was ${r.reviewUrl.replace(cfg.baseUrl, '/')}), so "Add to Cart without a size" could not be checked. Worth checking by hand.`);
        out.push('no-size check not possible (the page left the completed ring)');
      } else {
        const before = (await cartJson(page))?.item_count ?? 0;
        const nd = dialogs.length;
        c.step('Click Add to Cart with no ring size');
        await tap(page.locator('button.vdb-rc-pdp-actions__primary-btn'), '"Add to Cart" on the completed ring');
        await page.waitForTimeout(5000);
        const after = (await cartJson(page))?.item_count ?? 0;
        const main = await page.locator('#MainContent').innerText().catch(() => '');
        const errEl = (await page.locator('[class*=error]:visible, [class*=invalid]:visible, [role=alert]:visible').allInnerTexts().catch(() => [] as string[])).map(t => t.trim()).find(t => /size/i.test(t));
        const inline = errEl ?? main.match(/[^.\n]*((select|choose|enter|pick)[^.\n]{0,30}size|size[^.\n]{0,30}(required|missing|select))[^.\n]*/i)?.[0]?.trim();
        const msg = dialogs.length > nd ? dialogs[dialogs.length - 1] : inline;
        c.check(after === before, `Add to Cart worked without a ring size (cart went from ${before} to ${after} items)`);
        c.check(!!msg, 'No message asks for a ring size when Add to Cart is clicked without one');
        out.push(`no size: ${msg ? `"${msg}"` : 'no message'}, cart ${after === before ? 'unchanged' : 'changed'}`);
      }
      // 2. size 6.5 is kept when the setting variation (metal) changes
      await open(page, cfg, `${RB}rb-setting-details?in_journey=true&ring_stock_num=${encodeURIComponent(r.setting?.stock ?? r.settingRow.stock_num)}&ring_reference_id=${r.settingRow.vendor_id}`, c, 'the setting page');
      await must(visible(page.locator('a.vdb-rc-setting-pdp__select-btn'), 30_000), 'see the setting page');
      await chooseSize(page, c, 6.5);
      await page.waitForTimeout(1500);
      c.step('Change the setting variation (metal)');
      await chooseMetal(page, c);
      await page.waitForTimeout(2000);
      const kept = await sizeShown(page);
      c.check(Number(kept) === 6.5, `After changing the metal the ring size shows "${kept || 'none'}" instead of 6.5`);
      out.push(`size 6.5 → after the metal change shows ${kept || 'none'}`);
      c.actual = out.join('; ') + '.';
    }, [], 300_000);
  } finally { await ctx.close().catch(() => {}); }
}

export const RING_GROUPS = {
  journeys: ['RC-01', 'RC-02', 'RC-14', 'RC-12', 'RC-13'],
  stoneFirst: ['RC-03', 'RC-04', 'RC-05'],
  lists: ['RC-06', 'RC-07', 'RC-08', 'RC-09', 'RC-10'],
  size: ['RC-11'],
};
void settingStockOf;
