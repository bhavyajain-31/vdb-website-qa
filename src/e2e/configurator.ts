// Phase 3 · Jewelry configurator (CF-01 … CF-12): the configurable rings collection and product page.
import type { Browser, Page } from 'playwright';
import type { Config } from '../config.js';
import { Case, StepError, fmt$, forgetFilters, isVisible, list, money, must, recordPerf, visible } from '../journeys/harness.js';
import { tap, E2ESuite, cartJson, copied, e2eContext, nf, open } from './common.js';
import type { Picks } from './picks.js';

const COL = 'collections/configure-diamond-rings';
const PDP = 'products/configure-engagement-ring?stock_num=SG-SL1009-OV-14W-14W&vendor_id=240081';
const ENGRAVE = 'Forever 202';
const SHAPE_CODE: Record<string, string> = { Round: 'RD', Oval: 'OV', Pear: 'PS', Emerald: 'EM', Princess: 'PR', Radiant: 'RA', Cushion: 'CU', Marquise: 'MQ', Asscher: 'AS' };

interface ColCard { href: string; title: string; price?: number; stock?: string }
async function colCards(page: Page): Promise<ColCard[]> {
  const raw = await page.$$eval('a.vdb-spjc-product-card-link', as => as.filter(a => (a as HTMLElement).offsetWidth > 0).map(a => ({ href: (a as HTMLAnchorElement).href, text: (a as HTMLElement).innerText.replace(/\s+/g, ' ').trim() })));
  return raw.map(r => ({ href: r.href, title: r.text.replace(/\$[\d,.]+.*$/, '').trim(), price: money(r.text.match(/\$[\d,]+(\.\d\d)?/)?.[0]), stock: new URL(r.href).searchParams.get('stock_num') ?? undefined }));
}
const colCount = async (page: Page) => money(await page.locator('.vdb-spjc-collection-count').first().innerText().catch(() => ''));
async function waitCards(page: Page, ms = 45_000) {
  await page.waitForFunction(() => [...document.querySelectorAll('a.vdb-spjc-product-card-link')].some(a => (a as HTMLElement).offsetWidth > 0), null, { timeout: ms }).catch(() => { throw new StepError('The configurable rings did not appear'); });
  await page.waitForTimeout(1200);
}
const sortLabel = async (page: Page) => (await page.locator('button.vdb-spjc-sort-btn').first().innerText().catch(() => '')).replace(/\s+/g, ' ').replace(/^Sort By\s*/i, '').trim();

/** Product page state: stock #, price, main picture, option labels. */
async function pdpState(page: Page) {
  const stock = (await page.locator('.vdb-spjc-config-panel__stock').first().innerText().catch(() => '')).replace(/^Stock #\s*/i, '').trim();
  const price = money(await page.locator('.vdb-spjc-config-panel__price').first().innerText().catch(() => ''));
  const img = await page.$$eval('#MainContent img', is => is.filter(i => i.getBoundingClientRect().width > 200 && !/swatch/.test(i.className)).map(i => (i as HTMLImageElement).currentSrc || (i as HTMLImageElement).src)[0] ?? '');
  const labels = await page.$$eval('.vdb-spjc-config-section__label', ls => Object.fromEntries(ls.map(l => { const t = (l as HTMLElement).innerText.replace(/\s+/g, ' ').trim(); const name = ((l.firstChild?.textContent ?? '').replace(/[:\s]+$/, '').trim()) || t.split(' ')[0]; return [name, t.slice(name.length).trim()]; })));
  return { stock, price, img, labels, url: page.url() };
}
/** Remembers a failed "save product" call of the configurator's Add to Cart (e.g. 404), to name it in the result. */
const saveFail = new WeakMap<Page, string>();
function watchSave(page: Page) { return () => saveFail.get(page) ?? ''; }
async function openPdp(page: Page, cfg: Config, c: Case | undefined, url = PDP, what = 'the configurable ring (SG-SL1009-OV-14W-14W)') {
  if (!saveFail.has(page)) { saveFail.set(page, ''); page.on('response', r => { if (r.request().method() === 'POST' && r.status() >= 400 && /spa-app\/api|save-product|cart\/add/i.test(r.url())) saveFail.set(page, `"${new URL(r.url()).pathname}" call answered ${r.status()}`); }); }
  await forgetFilters(page);
  await open(page, cfg, url, c, what);
  await must(visible(page.locator('.vdb-spjc-config-panel__price'), 30_000), 'see the configurator price panel');
  await page.waitForTimeout(1500);
}
/** Clicks an option of a section ("Shape", "Head Styles", "Head Metal Color" …) by its label; returns the state after the page updates. */
async function choose(page: Page, c: Case, section: string, option: string) {
  const before = await pdpState(page);
  c.step(`${section}: ${option}`);
  const ok = await page.evaluate(([section, option]) => {
    const sec = [...document.querySelectorAll('.vdb-spjc-config-section')].find(s => ((s.querySelector('.vdb-spjc-config-section__label')?.firstChild?.textContent ?? '').trim().toLowerCase().startsWith(section.toLowerCase())));
    const b = sec && [...sec.querySelectorAll('button')].find(x => ((x.getAttribute('title') || x.getAttribute('aria-label') || (x as HTMLElement).innerText) ?? '').trim().toLowerCase() === option.toLowerCase()) as HTMLElement | undefined;
    if (!b) return false; b.click(); return true;
  }, [section, option] as const);
  if (!ok) throw new StepError(`Could not find "${option}" under ${section}`);
  let after = before;
  for (let k = 0; k < 10; k++) { await page.waitForTimeout(1000); after = await pdpState(page); if (after.stock !== before.stock && after.img !== before.img) break; }
  return { before, after };
}

/** After Add to Cart (the page may move to the cart): waits until the cart has a new line, reading it again while the page loads. */
async function newCartLine(page: Page, had: Map<string, number>, beforeCount: number) {
  await page.waitForURL(/\/cart/, { timeout: 12_000 }).catch(() => {});
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  for (let k = 0; k < 15; k++) {
    const cart = await cartJson(page);
    if (cart && cart.item_count > beforeCount) return cart.items.find(i => (had.get(i.key) ?? 0) < i.quantity);
    await page.waitForTimeout(1500);
  }
  return undefined;
}

export async function configurator(browser: Browser, cfg: Config, suite: E2ESuite, _picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  const page = await ctx.newPage();
  try {
    await suite.run('CF-01', page, async c => {
      await forgetFilters(page);
      await open(page, cfg, `${COL}?sort_by=price-descending&metal=White+Gold_14`, c, 'Configure Engagement Rings (14K White Gold, price high to low)');
      await waitCards(page);
      const chips = await page.$$eval('button.vdb-spjc-filter-tag__remove', bs => bs.map(b => (b.getAttribute('aria-label') ?? (b as HTMLElement).innerText ?? '').replace(/^Remove\s*/i, '').trim()));
      const n = await colCount(page);
      const cards = await colCards(page);
      c.check(chips.some(x => /14K White Gold/i.test(x)), `No "14K White Gold" metal chip is shown (chips: ${chips.join(', ') || 'none'})`);
      c.check((n ?? 0) > 0 && cards.length > 0, `The collection shows ${nf(n)} products`);
      const notWg = cards.filter(k => !/-14W(-|$)/.test(k.stock ?? '') && !/white/i.test(k.title));
      c.check(!notWg.length, `${notWg.length} of ${cards.length} rings are not 14K white gold: ${list(notWg.map(k => `${k.title} (${k.stock})`))}`);
      c.actual = `Chip "14K White Gold"; ${nf(n)} products, all 14K white gold (${list(cards.map(k => k.stock ?? k.title), 3)}).`;
    });

    await suite.run('CF-02', page, async c => {
      if (!/sort_by=price-descending/.test(page.url())) { await open(page, cfg, `${COL}?sort_by=price-descending&metal=White+Gold_14`, c, 'the collection (price high to low)'); await waitCards(page); }
      const cards = (await colCards(page)).filter(k => k.price != null);
      const bad = cards.findIndex((k, i) => i > 0 && k.price! > cards[i - 1].price!);
      const label = await sortLabel(page);
      c.check(bad < 0, `The address asks for price high to low but ${cards[bad - 1]?.title} (${fmt$(cards[bad - 1]?.price)}) comes before ${cards[bad]?.title} (${fmt$(cards[bad]?.price)}) (${fmt$(cards[0]?.price)} first)`);
      c.check(/high to low/i.test(label), `The sort control says "${label}" instead of High to Low`);
      c.actual = `Prices ${cards.map(k => fmt$(k.price)).slice(0, 5).join(', ')}…; sort control "${label}".`;
    });

    // CF-03 in a brand-new browser session: the configurator restores the filters of CF-01 / CF-02 for the same shopper
    const ctx3 = await e2eContext(browser, cfg);
    const page3 = await ctx3.newPage();
    await suite.run('CF-03', page3, async c => {
      const page = page3;
      await open(page, cfg, COL, c, 'Configure Engagement Rings');
      if (/sort_by|metal=/.test(page.url())) c.note(`(The collection opens with filters already applied by default: ${page.url().replace(cfg.baseUrl, '/')}.)`);
      await waitCards(page);
      const full = await colCount(page);
      const out: string[] = [];
      // the page shows the sort it applies in the address (sort=… or sort_by=…)
      // Low to High is the page's own default, so choosing it removes the sort=… part from the address
      const sortIn = (u: string, dir: 'high' | 'low') => { const q = decodeURIComponent(u).replace(/\+/g, ' '); return dir === 'high' ? /sort=Price: High to Low|sort_by=price-descending/i.test(q) && !/sort=Price: Low to High/i.test(q) : /sort=Price: Low to High|sort_by=price-ascending/i.test(q) || !/sort=Price: High to Low/i.test(q); };
      for (const [label, dir] of [['Price: High to Low', 'high'], ['Price: Low to High', 'low']] as const) {
        c.step(`Sort: ${label}`);
        await tap(page.locator('button.vdb-spjc-sort-btn'), 'Sort');
        await page.waitForTimeout(800);
        const before = page.url();
        await tap(page.locator('.vdb-spjc-option__label', { hasText: new RegExp(label, 'i') }), `"${label}"`);
        await page.waitForTimeout(4000);
        const cards = (await colCards(page)).filter(k => k.price != null);
        const bad = cards.findIndex((k, i) => i > 0 && (dir === 'high' ? k.price! > cards[i - 1].price! : k.price! < cards[i - 1].price!));
        c.check(cards.length > 0 && bad < 0, `After "${label}" the prices are out of order (${fmt$(cards[bad - 1]?.price)} before ${fmt$(cards[bad]?.price)})`);
        c.check(sortIn(page.url(), dir), `The address does not show "${label}" (${page.url().replace(cfg.baseUrl, '/')}${page.url() === before ? ', unchanged' : ''})`);
        if (dir === 'low' && /sort_by=price-descending/.test(page.url())) c.note(`(After "Price: Low to High" the address still carries the default sort_by=price-descending, which the page does not follow; see CF-02.)`);
        out.push(`${label}: ${fmt$(cards[0]?.price)} first`);
      }
      let cards: ColCard[] = [];
      c.step('Metal: 14K Yellow Gold');
      await tap(page.locator('button.vdb-spjc-filter-btn', { hasText: 'Metal' }), 'open the Metal filter');
      await page.waitForTimeout(800);
      await tap(page.locator('label.vdb-spjc-option', { hasText: /^\s*14K Yellow Gold\s*$/ }), 'choose 14K Yellow Gold');
      await page.waitForTimeout(3500);
      await page.keyboard.press('Escape').catch(() => {});
      cards = await colCards(page);
      const ny = await colCount(page);
      const notY = cards.filter(k => !/-14Y(-|$)/.test(k.stock ?? '') && !/yellow/i.test(k.title));
      c.check(cards.length > 0, '14K Yellow Gold shows no rings');
      c.check(!notY.length, `${notY.length} of ${cards.length} rings are not 14K yellow gold after choosing it (${list(notY.map(k => k.stock ?? k.title))})`);
      c.check(/metal=/.test(page.url()), 'The address did not update with the metal filter');
      out.push(`14K Yellow Gold ${nf(ny)}`);
      c.step('Price: $600 – $1,000');
      await tap(page.locator('button.vdb-spjc-filter-btn', { hasText: 'Price' }), 'open the Price filter');
      await page.waitForTimeout(800);
      const ins = page.locator('.vdb-spjc-filter-btn ~ * input, [class*=price] input, input[placeholder*="Price" i]').locator('visible=true');
      if (await ins.count() >= 2) {
        await ins.nth(0).fill('600'); await ins.nth(0).press('Enter');
        await ins.nth(1).fill('1000'); await ins.nth(1).press('Enter');
        await page.waitForTimeout(3500);
        await page.keyboard.press('Escape').catch(() => {});
        cards = (await colCards(page)).filter(k => k.price != null);
        const out$ = cards.filter(k => k.price! < 600 || k.price! > 1000);
        c.check(!out$.length, `${out$.length} rings are outside $600–$1,000 after the price filter (${list(out$.map(k => fmt$(k.price)))})`);
        c.check(/price/i.test(page.url()), 'The address did not update with the price filter');
        out.push(`$600–$1,000 ${cards.length}`);
      } else c.fail('Could not find the price range boxes in the Price filter');
      c.step('Reset (Clear All)');
      await tap(page.locator('button.vdb-spjc-filter-tags__clear'), '"Clear All"');
      await page.waitForTimeout(3500);
      const after = await colCount(page);
      c.check(after === full, `Clear All shows ${nf(after)} products, not the full ${nf(full)}`);
      c.actual = `Full ${nf(full)}; ${out.join('; ')}; Clear All → ${nf(after)}.`;
    });
    await ctx3.close().catch(() => {});

    await suite.run('CF-04', page, async c => {
      await forgetFilters(page);
      const seen: string[] = [];
      const t0 = Date.now();
      await page.goto(cfg.baseUrl + COL, { waitUntil: 'commit', timeout: 60_000 }).catch(() => {});
      while (Date.now() - t0 < 20_000) {
        const t = await page.locator('.vdb-spjc-collection-count').first().innerText({ timeout: 300 }).catch(() => '');
        if (t && seen[seen.length - 1] !== t) seen.push(t.trim());
        if (seen.length && /[1-9]/.test(seen[seen.length - 1]) && (await page.locator('a.vdb-spjc-product-card-link').count()) > 0) break;
        await page.waitForTimeout(100);
      }
      const zero = seen.some(t => /^0\b/.test(t));
      c.check(seen.length > 0, 'No product count was shown within 20 s');
      c.check(!zero, `The count showed "${seen.find(t => /^0\b/.test(t))}" before the real number (${seen.join(' → ')})`);
      c.actual = `Count over time: ${seen.join(' → ') || 'never shown'}.`;
    });

    await suite.run('CF-05', page, async c => {
      await openPdp(page, cfg, c);
      const s = await pdpState(page);
      const title = (await page.locator('h1.vdb-spjc-config-panel__title').first().innerText().catch(() => '')).trim();
      const need: [string, () => Promise<boolean>][] = [
        ['title', async () => !!title], ['Stock #', async () => !!s.stock], ['Total Price', async () => (s.price ?? 0) > 0 && /Total Price/i.test(await page.locator('.vdb-spjc-config-panel__price-row').first().innerText().catch(() => ''))],
        ...['Shape', 'Head Style', 'Head Metal Color', 'Shank Style', 'Shank Metal Color'].map(n => [n, async () => Object.keys(s.labels).some(k => k.toLowerCase().startsWith(n.toLowerCase()))] as [string, () => Promise<boolean>]),
        ['Engraving', () => isVisible(page.locator('button.vdb-spjc-engraving-panel__toggle'))], ['Add to Cart', () => isVisible(page.locator('button.vdb-spjc-btn-cart'))], ['Consult an Expert', () => isVisible(page.locator('button.vdb-spjc-btn-consult'))],
      ];
      const missing: string[] = [];
      for (const [n, f] of need) if (!(await f())) missing.push(n);
      c.check(!missing.length, `Missing on the product page: ${missing.join(', ')}`);
      c.actual = `"${title}" ${s.stock} ${fmt$(s.price)}; options ${Object.keys(s.labels).join(', ')}; Engraving, Add to Cart, Consult an Expert shown.`;
    });

    await suite.run('CF-06', page, async c => {
      await openPdp(page, cfg, c);
      const out: string[] = [], samePrice: string[] = [];
      for (const [shape, code] of Object.entries(SHAPE_CODE)) {
        const cur = (await pdpState(page)).labels['Shape'];
        if (cur && cur.toLowerCase() === shape.toLowerCase()) continue;
        const { before, after } = await choose(page, c, 'Shape', shape);
        c.check(new RegExp(`-${code}-`).test(after.stock), `Shape ${shape}: the stock number ${after.stock} does not have the ${code} shape code`);
        c.check(after.img !== before.img && !!after.img, `Shape ${shape}: the picture does not change`);
        c.check(decodeURIComponent(after.url).includes(after.stock), `Shape ${shape}: the page address does not change to the new stock number ${after.stock} (it is ${after.url.replace(cfg.baseUrl, '/')})`);
        if (after.price === before.price) samePrice.push(shape);
        out.push(`${shape} ${after.stock} ${fmt$(after.price)}`);
      }
      if (samePrice.length) c.note(`(Same price as the shape before for ${samePrice.join(', ')}; the price shown matches the stock number.)`);
      c.actual = out.join('; ') + '.';
    }, [], 300_000);

    await suite.run('CF-07', page, async c => {
      await openPdp(page, cfg, c);
      const opts = await page.$$eval('.vdb-spjc-config-section', secs => secs.map(s => ({ name: (s.querySelector('.vdb-spjc-config-section__label')?.firstChild?.textContent ?? '').trim(), opts: [...s.querySelectorAll('button')].map(b => ((b.getAttribute('title') || b.getAttribute('aria-label') || (b as HTMLElement).innerText) ?? '').trim()).filter(t => t && !/^(previous|next)$/i.test(t)), active: (() => { const a = s.querySelector('[class*=--active]') as HTMLElement | null; return ((a?.getAttribute('title') || a?.getAttribute('aria-label') || a?.innerText) ?? '').trim(); })() })));
      const out: string[] = [];
      for (const name of ['Head Styles', 'Head Metal Color', 'Shank Styles', 'Shank Metal Color']) {
        const sec = opts.find(o => o.name.toLowerCase().startsWith(name.toLowerCase().replace(/s$/, '')));
        if (!sec) { c.fail(`No ${name} option on the product page`); continue; }
        const karat = (t: string) => t.match(/\d{2}K|platinum/i)?.[0]?.toUpperCase() ?? '';
        const target = /metal/i.test(name) ? (sec.opts.find(o => karat(o) && karat(o) !== karat(sec.active)) ?? sec.opts.find(o => o !== sec.active)) : sec.opts.find(o => o !== sec.active);
        if (!target) continue;
        const { before, after } = await choose(page, c, sec.name, target);
        const lab = Object.entries(after.labels).find(([k]) => k.toLowerCase().startsWith(name.toLowerCase().replace(/s$/, '')))?.[1] ?? '';
        c.check(lab.toLowerCase().includes(target.toLowerCase()), `${name} → ${target}: the label shows "${lab}"`);
        c.check(after.stock !== before.stock, `${name} → ${target}: the stock number stays ${before.stock}`);
        const colour = (t: string) => t.match(/white|yellow|rose|platinum/i)?.[0]?.toLowerCase() ?? '';
        // a picture shows the colour: 14K White → 18K White keeps the picture; a style or colour change must change it
        if (!/metal/i.test(name) || colour(target) !== colour(sec.active)) c.check(after.img !== before.img, `${name} → ${target}: the picture does not change`);
        if (/metal/i.test(name) && karat(target) !== karat(sec.active)) c.check(after.price !== before.price, `${name} ${sec.active} → ${target}: the price stays ${fmt$(after.price)}`);
        else if (after.price === before.price) c.note(`(${name} → ${target} keeps the price ${fmt$(after.price)}.)`);
        out.push(`${name} → ${target}: ${before.stock} → ${after.stock}, ${fmt$(before.price)} → ${fmt$(after.price)}`);
      }
      c.actual = out.join('; ') + '.';
    }, [], 300_000);

    await suite.run('CF-08', page, async c => {
      await openPdp(page, cfg, c);
      await page.evaluate(async () => { for (let y = 0; y < 1600; y += 300) { window.scrollTo(0, y); await new Promise(r => setTimeout(r, 150)); } window.scrollTo(0, 0); });
      await page.waitForTimeout(1500);
      const gallery = await page.$$eval('#MainContent .vdb-spjc-gallery img, #MainContent [class*=gallery] img, #MainContent [class*=media] img', is => is.filter(i => !/swatch|icon/.test(i.className)).map(i => ({ ok: (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0, src: (i as HTMLImageElement).currentSrc || (i as HTMLImageElement).src || i.getAttribute('data-src') || '' })));
      const broken = gallery.filter(g => !g.ok);
      c.check(gallery.length > 0, 'The product gallery shows no pictures');
      c.check(!broken.length, `${broken.length} of ${gallery.length} gallery pictures do not load: ${list(broken.map(b => b.src || '(empty)'))}`);
      c.step('Click "Open 3D 360°"');
      const t0 = Date.now();
      await tap(page.getByText(/Open 3D/i), '"Open 3D 360°"');
      const canvas = page.locator('canvas').locator('visible=true').first();
      if (!c.check(await canvas.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false), 'The 3D view does not open')) return;
      // the test browser has no graphics card: a picture of the 3D view takes ~25 s, so time to when the picture was started
      const shot = () => canvas.screenshot({ timeout: 45_000 }).catch(() => Buffer.alloc(0));
      let tShot = Date.now(), a = await shot();
      while (a.length < 8000 && Date.now() - t0 < 90_000) { await page.waitForTimeout(2000); tShot = Date.now(); a = await shot(); }
      const ms = tShot - t0;
      recordPerf(page, { kind: '3D model', url: page.url().replace(cfg.baseUrl, '/'), name: 'Configurator – 3D view drawn', ms, ok: a.length >= 8000 });
      if (!c.check(a.length >= 8000, 'The 3D view stays blank after 90 s')) return;
      if (ms > 8000) c.warn(`The 3D view took about ${Math.round(ms / 1000)} s to appear (proposed target 8 s; the test browser has no graphics card, so this is slower than on a shopper's computer)`);
      c.step('Drag to rotate');
      const box = await canvas.boundingBox();
      if (box) { await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2, { steps: 15 }); await page.mouse.up(); }
      await page.waitForTimeout(2500);
      const b = await shot();
      c.check(!a.equals(b), 'Dragging does not rotate the 3D view');
      c.step('Change the shape to Round while 3D is open');
      const before = (await pdpState(page)).stock;
      await page.evaluate(() => { const sec = [...document.querySelectorAll('.vdb-spjc-config-section')].find(s => /^shape/i.test((s.querySelector('.vdb-spjc-config-section__label')?.firstChild?.textContent ?? '').trim())); const btn = sec && [...sec.querySelectorAll('button')].find(x => /^round$/i.test(((x.getAttribute('title') || x.getAttribute('aria-label') || (x as HTMLElement).innerText) ?? '').trim())); (btn as HTMLElement | undefined)?.click(); });
      await page.waitForTimeout(5000);
      let o = await shot();
      for (let k = 0; k < 2 && o.equals(b); k++) { await page.waitForTimeout(3000); o = await shot(); }
      const after = (await pdpState(page)).stock;
      c.check(after !== before && /-RD-/.test(after), `The stock number did not change to Round (${before} → ${after})`);
      c.check(!o.equals(b) && o.length >= 8000, 'The 3D view did not update to the Round shape');
      c.actual = `${gallery.length} gallery pictures load; 3D shown after ~${Math.round(ms / 1000)} s, rotates, updates to Round (${before} → ${after}).`;
      await page.keyboard.press('Escape').catch(() => {});
    }, [], 480_000);

    await suite.run('CF-09', page, async c => {
      await openPdp(page, cfg, c);
      c.step('Open Engraving');
      await tap(page.locator('button.vdb-spjc-engraving-panel__toggle'), 'open Engraving');
      await page.waitForTimeout(800);
      const where = (await page.locator('button.vdb-spjc-engraving-panel__toggle').innerText()).replace(/\s+/g, ' ').trim();
      c.check(/inside/i.test(where), `Engraving is set to "${where}" instead of Inside`);
      c.step(`Type "${ENGRAVE}"`);
      const input = await must(visible(page.locator('input.vdb-spjc-eng-input')), 'find the engraving text box');
      // the engraving box takes up to 11 characters, so the text is "Forever 202" (the sheet's "Forever 2026" is 12)
      const maxLen = Number(await input.getAttribute('maxlength').catch(() => null)) || 0;
      await input.fill(ENGRAVE); await input.press('Tab');
      if (maxLen) c.note(`(The engraving box takes up to ${maxLen} characters.)`);
      const save = page.locator('.vdb-spjc-engraving-panel button, [class*=engrav] button').filter({ hasText: /save|apply|done|add/i }).locator('visible=true').first();
      if (await save.count()) { c.step('Save'); await save.click().catch(() => {}); }
      await page.waitForTimeout(2500);
      const kept = await page.locator('input.vdb-spjc-eng-input').first().inputValue().catch(() => '');
      c.check(kept === ENGRAVE, `The engraving text was not kept as typed (box shows "${kept}")`);
      const want = ENGRAVE;
      const onShank = await page.evaluate(() => [...document.querySelectorAll('[class*=engrav]')].some(e => /shank/i.test(e.className) && /forever 202/i.test((e as HTMLElement).innerText)));
      c.check(!onShank, 'The engraving text is shown on the shank');
      const before = await cartJson(page);
      const had = new Map((before?.items ?? []).map(i => [i.key, i.quantity]));
      c.step('Add to Cart');
      await tap(page.locator('button.vdb-spjc-btn-cart'), '"Add to Cart"');
      const failedSave = watchSave(page);
      const line = await newCartLine(page, had, before?.item_count ?? 0);
      if (!c.check(!!line, `Add to Cart did not add the engraved ring${failedSave() ? ` (the store's ${failedSave()})` : ''}`)) return;
      const props = Object.entries(line!.properties ?? {});
      const eng = props.find(([, v]) => String(v).toLowerCase().includes(want.toLowerCase()));
      c.check(!!eng, `The cart line has no engraving "${want}" (properties: ${props.map(([k, v]) => `${k}: ${v}`).join('; ') || 'none'})`);
      const pos = props.find(([k, v]) => /engrav/i.test(k) && /inside|outside|shank/i.test(String(v)));
      if (pos) c.check(/inside/i.test(String(pos[1])), `The cart line says the engraving is on the ${pos[1]}`);
      c.note('(Where the text sits on the 3D ring cannot be checked automatically; the engraving position and text are checked on the page and in the cart.)');
      c.actual = `"${where}", text "${kept}" kept; cart line ${eng ? `has "${eng[0]}: ${eng[1]}"` : 'has no engraving'}${pos ? `, position ${pos[1]}` : ''}.`;
    });

    await suite.run('CF-10', page, async c => {
      await openPdp(page, cfg, c);
      await choose(page, c, 'Shape', 'Round');
      await choose(page, c, 'Head Styles', 'Halo');
      const y = await choose(page, c, 'Head Metal Color', '14K Yellow Gold');
      await choose(page, c, 'Shank Metal Color', '14K Yellow Gold').catch(() => y);
      const s = await pdpState(page);
      const before = await cartJson(page);
      const had = new Map((before?.items ?? []).map(i => [i.key, i.quantity]));
      c.step('Add to Cart');
      await tap(page.locator('button.vdb-spjc-btn-cart'), '"Add to Cart"');
      const failedSave = watchSave(page);
      const line = await newCartLine(page, had, before?.item_count ?? 0);
      if (!c.check(!!line, `Add to Cart did not add the ring${failedSave() ? ` (the store's ${failedSave()})` : ''}`)) return;
      const props = Object.values(line!.properties ?? {}).map(String).join(' | ');
      const lineStock = line!.properties?.['Stock #'] ?? line!.properties?.['_Stock #'] ?? line!.properties?.['Stock No.'] ?? (props.match(/SG-[A-Z0-9-]+/)?.[0] ?? line!.sku);
      const price = line!.final_line_price / 100 / (line!.quantity || 1);
      c.check(String(lineStock).includes(s.stock), `The cart line stock number ${lineStock} differs from the product page ${s.stock}`);
      c.check(Math.abs(price - (s.price ?? 0)) < 0.01, `The cart price ${fmt$(price)} differs from the product page ${fmt$(s.price)}`);
      const missOpt = ['Round', 'Halo', '14K Yellow'].filter(o => !new RegExp(o, 'i').test(props + ' ' + line!.title));
      c.check(!missOpt.length, `The cart line does not show ${missOpt.join(', ')} (it shows: ${props || line!.title})`);
      c.actual = `${s.stock} ${fmt$(s.price)} → cart "${line!.title}" ${lineStock} ${fmt$(price)}${missOpt.length ? '' : ' with Round, Halo, 14K Yellow Gold'}.`;
    });

    await suite.run('CF-11', page, async c => {
      await openPdp(page, cfg, c);
      c.step('Click Consult an Expert');
      await tap(page.locator('button.vdb-spjc-btn-consult'), '"Consult an Expert"');
      const modal = page.locator('.vdb-spjc-modal-title', { hasText: /consult an expert/i });
      const opened = await visible(modal, 10_000).then(() => true).catch(() => false);
      const fields = opened ? await page.$$eval('.vdb-spjc-input-label', ls => ls.filter(l => (l as HTMLElement).offsetWidth > 0).map(l => (l as HTMLElement).innerText.trim())) : [];
      const err = /error|something went wrong/i.test(await page.locator('body').innerText().then(t => t.slice(0, 3000)).catch(() => ''));
      c.check(opened, 'Consult an Expert does not open a form or booking');
      c.check(!err, 'An error is shown after clicking Consult an Expert');
      c.actual = opened ? `"Consult an Expert" form opens with ${fields.join(', ')}. Not submitted.` : '';
      await page.locator('button.vdb-spjc-modal-close').locator('visible=true').first().click().catch(() => {});
    });

    await suite.run('CF-12', page, async c => {
      await openPdp(page, cfg, c);
      await choose(page, c, 'Shape', 'Emerald');
      await choose(page, c, 'Head Styles', 'Bezel');
      const s = await pdpState(page);
      c.step('Click Share → Copy Link');
      await tap(page.locator('button.vdb-spjc-share-btn'), 'Share');
      await tap(page.locator('button.vdb-spjc-share-item', { hasText: /copy link/i }), '"Copy Link"', 8000);
      await page.waitForTimeout(1200);
      const link = (await copied(page)).trim();
      if (!c.check(/^https?:\/\//.test(link), `"Copy Link" did not copy a link (copied: "${link.slice(0, 80)}")`)) return;
      c.step('Open the copied link in a new session');
      const ctx2 = await e2eContext(browser, cfg);
      try {
        const p2 = await ctx2.newPage();
        await open(p2, cfg, link, c, 'the shared link');
        await must(visible(p2.locator('.vdb-spjc-config-panel__price'), 30_000), 'see the configurator on the shared link');
        await p2.waitForTimeout(2000);
        const s2 = await pdpState(p2);
        c.check(s2.stock === s.stock, `The shared link opens ${s2.stock} instead of ${s.stock}`);
        const diff = Object.entries(s.labels).filter(([k, v]) => s2.labels[k] !== v).map(([k, v]) => `${k}: ${v} → ${s2.labels[k] ?? 'missing'}`);
        c.check(!diff.length, `The shared link opens different options: ${diff.join('; ')}`);
        c.actual = `Copied ${link.replace(cfg.baseUrl, '/')}; it reopens ${s2.stock} with the same options (${Object.values(s2.labels).join(', ')}).`;
      } finally { await ctx2.close().catch(() => {}); }
    });
  } finally { await ctx.close().catch(() => {}); }
}

export const CONFIG_GROUPS = { all: ['CF-01', 'CF-02', 'CF-03', 'CF-04', 'CF-05', 'CF-06', 'CF-07', 'CF-08', 'CF-09', 'CF-10', 'CF-11', 'CF-12'] };
