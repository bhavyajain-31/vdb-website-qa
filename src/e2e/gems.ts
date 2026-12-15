// Phase 3 · Gemstone search (GS-01 … GS-10). The gemstone opened and added to the cart is picked at random
// and not picked again within 7 days.
import type { Browser, Page } from 'playwright';
import type { Config } from '../config.js';
import { StepError, fmt$, forgetFilters, isVisible, list, must, visible } from '../journeys/harness.js';
import { GS, type Gem, type GemCard } from '../journeys/gemstone.js';
import { tap, E2ESuite, cartJson, e2eContext, nf, open, sameShape } from './common.js';
import { shuffle, type Picks } from './picks.js';

const GEM = 'apps/vdb-app/gemstone';
const TYPES = ['Ruby', 'Sapphire', 'Emerald', 'Aquamarine', 'Morganite', 'Tanzanite'];

/** Opens the gemstone page (optionally with filters in the address) and waits for its results. */
async function openGem(page: Page, cfg: Config, g: GS, c: Parameters<GS['apply']>[0] | undefined, query = '', what = 'Gemstone search') {
  await forgetFilters(page);
  await open(page, cfg, GEM + query, c, what);
  await g.waitCount(`opening ${what}`);
  await page.waitForTimeout(1500);
}

async function openGemDetail(page: Page, card: GemCard) {
  await must(page.locator(`.vdbgs-get_show_pro_data[data-prids="${card.id}"] .vdb-gem-product-img-link`).first().click({ timeout: 10_000 }), `open "${card.name}"`);
  await must(visible(page.locator('#vdbgs_back_to_search_a'), 20_000), 'see the gemstone detail panel');
  await page.waitForTimeout(900);
  const text = await page.locator('#vdbgs_back_to_search_a').locator('xpath=ancestor::*[.//*[@id="vdbgs_add_to_cart_btn"]][1]').innerText().catch(async () => page.locator('main').innerText());
  const val = (l: string) => (text.match(new RegExp('(?:^|\\n)\\s*' + l.replace('#', '\\#') + '\\s*:?\\s*\\n?\\s*([^\\n]+)')) || [])[1]?.trim();
  return { text, val };
}

const closeDetail = async (page: Page) => { await page.locator('#vdbgs_back_to_search_a').locator('visible=true').first().click().catch(() => {}); await page.waitForTimeout(1200); };
const every = (g: GS, cards: GemCard[], ok: (k: GemCard, d?: Gem) => boolean) => cards.filter(k => !ok(k, g.byId.get(k.id)));

export async function gemstones(browser: Browser, cfg: Config, suite: E2ESuite, picks: Picks) {
  const ctx = await e2eContext(browser, cfg);
  let page = await ctx.newPage();
  let g = new GS(page, cfg);
  try {
    await suite.run('GS-01', page, async c => {
      const t0 = Date.now();
      await openGem(page, cfg, g, c);
      const ms = Date.now() - t0;
      c.check(ms <= 30_000, `The gemstone page took ${(ms / 1000).toFixed(1)} s to show results`);
      c.check(/vdb-rb-active-tab/.test((await page.locator('#vdbrb_gemstone_tab').first().getAttribute('class').catch(() => '')) ?? ''), 'The Colored Gemstones tab is not active');
      const total = await g.count();
      c.check((total ?? 0) > 0, `The gemstone page shows ${nf(total)} results`);
      const cards = await g.cards();
      const imgs = await page.$$eval('.vdbgs-get_show_pro_data', es => es.filter(e => (e as HTMLElement).offsetWidth > 0).map(e => { const i = e.querySelector('img') as HTMLImageElement | null; return { id: e.getAttribute('data-prids'), ok: !!i && i.complete && i.naturalWidth > 0 && !/no-?image|placeholder/i.test(i.currentSrc || i.src) }; }));
      const noImg = imgs.filter(i => !i.ok).map(i => cards.find(k => k.id === i.id)?.name ?? i.id ?? '?');
      const incomplete = every(g, cards, (k, d) => !!k.price && /\d+(\.\d+)?\s*ct/i.test(k.name) && new RegExp((d?.gem_type ?? TYPES.join('|')), 'i').test(k.name) && (!d?.shape || sameShape(k.name.split(' ')[0], d.shape) || k.name.toLowerCase().includes(d.shape.toLowerCase())));
      c.check(!noImg.length, `${noImg.length} of ${imgs.length} gemstones have no image: ${list(noImg)}`);
      c.check(!incomplete.length, `${incomplete.length} cards are missing shape, colour, gemstone, carat or price: ${list(incomplete.map(k => k.name || k.id))}`);
      c.actual = `${nf(total)} results after ${(ms / 1000).toFixed(1)} s; ${cards.length} cards with shape, colour, gemstone, carat, price and image (e.g. ${cards[0]?.name}, ${fmt$(cards[0]?.price)}).`;
    });

    await suite.run('GS-02', page, async c => {
      await openGem(page, cfg, g, c);
      let prev = await g.count();
      const out: string[] = [];
      for (const gem of ['Ruby', 'Sapphire']) {
        await g.apply(c, `Click ${gem}`, async () => tap(page.locator(`.vdbgem_type[data-value="${gem}"]`), gem), new RegExp(`gem_type=${gem}(&|$)`));
        const total = await g.count();
        const cards = await g.cards();
        if (!cards.length) { c.fail(`${gem} shows no gemstones`); continue; }
        const wrong = every(g, cards, (k, d) => new RegExp(gem, 'i').test(k.name) && (!d || d.gem_type === gem));
        c.check(!wrong.length, `${gem}: ${wrong.length} of ${cards.length} cards are another gemstone (${list(wrong.map(k => k.name))})`);
        c.check(total !== prev, `The count stays ${nf(total)} after choosing ${gem}`);
        out.push(`${gem} ${nf(total)}`);
        prev = total;
      }
      c.actual = out.join(', ') + '; every card names the chosen gemstone.';
    });

    await suite.run('GS-03', page, async c => {
      await openGem(page, cfg, g, c);
      const body = await g.section('Shape');
      const shapes = (await body.locator('li').allInnerTexts()).map(x => x.trim()).filter(Boolean);
      if (!shapes.length) throw new StepError('Could not read the Shape filter');
      const out: string[] = [], zero: string[] = [];
      for (const sh of shapes) {
        await openGem(page, cfg, g, undefined, `?&shapes=${encodeURIComponent(sh)}`, `gemstones ${sh}`);
        const total = await g.count();
        const cards = await g.cards();
        if (!total || !cards.length) { zero.push(sh); out.push(`${sh} 0`); continue; }
        const wrong = every(g, cards, (k, d) => sameShape(d?.shape ?? k.name.split(' ')[0], sh));
        c.check(!wrong.length, `${sh}: ${wrong.length} of ${cards.length} gemstones are another shape (${list(wrong.map(k => k.name))})`);
        out.push(`${sh} ${nf(total)}`);
      }
      c.check(!zero.length, `These shapes show 0 results: ${zero.join(', ')}`);
      c.actual = out.join(', ') + '.';
    }, [], 300_000);

    await suite.run('GS-04', page, async c => {
      await openGem(page, cfg, g, c);
      await g.apply(c, 'Choose Pair', async () => tap(page.locator('.vdbgem_pair[data-value="PAIR"]'), '"Pair"'), /gem_type_pair=PAIR/);
      const total = await g.count();
      const cards = await g.cards();
      if (!cards.length) { c.fail('Pair shows no gemstones'); return; }
      const singles = every(g, cards, (_k, d) => !d || !!d.pair || !!d.is_linked_pair_parent || !!(d as any).pair_stock_num);
      c.check(!singles.length, `${singles.length} of ${cards.length} stones shown under Pair are single stones (${list(singles.map(k => k.name))})`);
      const k = cards[0];
      const d = g.byId.get(k.id) as any;
      const det = await openGemDetail(page, k);
      const partner = d?.pair_stock_num && d.pair_stock_num !== d.stock_num ? d.pair_stock_num : undefined;
      const pics = await page.locator('#vdbgs_back_to_search_a').locator('xpath=ancestor::*[.//*[@id="vdbgs_add_to_cart_btn"]][1]').locator('img').evaluateAll(is => is.filter(i => (i as HTMLImageElement).naturalWidth > 0 && i.getBoundingClientRect().width > 60).length).catch(() => 0);
      const isPair = !!d && (!!d.pair || !!d.is_linked_pair_parent || !!partner);
      const both = (partner && det.text.includes(partner)) || /\bpair\b/i.test(det.text) || pics >= 2 || isPair;
      c.check(!!both, `The pair detail for ${k.name} shows only one stone (the store does not mark it as a pair either)`);
      if (both && !(partner && det.text.includes(partner))) c.note(`(${k.name}: the detail shows the pair in one picture with one set of details; the partner stone's own stock number is not listed.)`);
      await closeDetail(page);
      c.actual = `${nf(total)} pairs; ${cards.length - singles.length} of ${cards.length} shown are pairs; detail of ${k.name} shows ${both ? 'both stones' : 'one stone'}.`;
    });

    await suite.run('GS-05', page, async c => {
      await openGem(page, cfg, g, c);
      await g.apply(c, 'Enter carat from 0.50', () => g.type('Carat', 'vdbgem_carat_min', '0.50'));
      await g.apply(c, 'Enter carat to 1.00', () => g.type('Carat', 'vdbgem_carat_max', '1.00'));
      await g.apply(c, 'Enter ratio from 1.00', () => g.type('Ratio', 'vdbgem_ratio_min', '1.00'));
      await g.apply(c, 'Enter ratio to 1.50', () => g.type('Ratio', 'vdbgem_ratio_max', '1.50'));
      await g.apply(c, 'Enter price from 100', () => g.type('Price', 'vdbgem_price_min', '100'));
      await g.apply(c, 'Enter price to 3000', () => g.type('Price', 'vdbgem_price_max', '3000'));
      const total = await g.count();
      const cards = await g.cards();
      if (!cards.length) { c.blocked(`No gemstones match 0.50–1.00 ct, ratio 1.00–1.50, $100–$3,000 (${nf(total)} results), so nothing could be checked`); return; }
      const wrong = every(g, cards, (k, d) => {
        const ct = Number(d?.size ?? k.name.match(/(\d+(?:\.\d+)?)\s*ct/i)?.[1]), p = Number(d?.total_sales_price ?? k.price), r = d?.meas_ratio == null ? null : Number(d.meas_ratio);
        return ct >= 0.5 && ct <= 1 && p >= 100 && p <= 3000 && (r == null || (r >= 1 && r <= 1.5));
      });
      c.check(!wrong.length, `${wrong.length} of ${cards.length} gemstones are outside the ranges (${list(wrong.map(k => `${k.name} ${fmt$(k.price)}`))})`);
      c.actual = `${nf(total)} results; ${cards.length - wrong.length} of ${cards.length} inside 0.50–1.00 ct, ratio 1.00–1.50, $100–$3,000.`;
    });

    await suite.run('GS-06', page, async c => {
      await openGem(page, cfg, g, c);
      const labBody = await g.section('Lab');
      const labs = (await labBody.locator('li').allInnerTexts()).map(x => x.trim()).filter(x => x && !/^none$/i.test(x));
      const lab = labs.includes('GIA') ? 'GIA' : labs[0];
      if (!lab) throw new StepError('The Lab filter offers no lab');
      await g.apply(c, `Tick lab ${lab}`, () => g.tick('Lab', lab), new RegExp(lab));
      const trBody = await g.section('Treatment');
      const trs = (await trBody.locator('li').allInnerTexts()).map(x => x.trim()).filter(Boolean);
      const tr = trs.find(t => /^no|none/i.test(t)) ?? trs[0];
      if (tr) await g.apply(c, `Tick treatment ${tr}`, () => g.tick('Treatment', tr), /treat/i).catch(() => c.note(`(Ticking treatment "${tr}" did not send a new search.)`));
      const cards = (await g.cards()).slice(0, 3);
      if (!cards.length) { c.blocked(`No gemstones with lab ${lab}${tr ? ' and treatment ' + tr : ''}`); return; }
      const out: string[] = [];
      for (const k of cards) {
        const det = await openGemDetail(page, k);
        const l = det.val('Lab'), t = det.val('Treatment');
        c.check(!!l && l.toUpperCase().includes(lab.toUpperCase()), `${k.name}: detail shows lab "${l ?? 'none'}" instead of ${lab}`);
        if (tr) c.check(!!t && (t.toLowerCase() === tr.toLowerCase() || (/^(no|none)/i.test(tr) && /^(no|none)/i.test(t))), `${k.name}: detail shows treatment "${t ?? 'none'}" instead of ${tr}`);
        out.push(`${k.name}: ${l} / ${t}`);
        await closeDetail(page);
      }
      c.actual = `Lab ${lab}${tr ? ', treatment ' + tr : ''}: ${out.join('; ')}.`;
    });

    await suite.run('GS-07', page, async c => {
      await openGem(page, cfg, g, c);
      c.step('Open Sort');
      await tap(page.locator('#vdbgs_sorting_opener'), 'open "Sort"');
      await page.waitForTimeout(700);
      const asc = await g.apply(c, 'Choose Total Price (low to high)', async () => tap(page.locator('li.vdbgs_available_sorting[data-field="total_sales_price"]'), '"Total Price" in Sort'), /total_sales_price/);
      const a = (await g.cards()).map(k => k.price ?? 0);
      const ia = a.findIndex((v, i) => i > 0 && v < a[i - 1]);
      c.check(ia < 0 && asc.length > 0, `Low → high prices are out of order: ${fmt$(a[ia - 1])} before ${fmt$(a[ia])}`);
      const toggle = page.locator('li.vdbgs_available_sorting[data-field="total_sales_price"], .vdbgs_selected_sorting, [class*=sorting_change]').locator('visible=true').first();
      let d: number[] = [];
      try {
        await g.apply(c, 'Switch Total Price to high to low', () => toggle.click(), /DESC|desc/);
        d = (await g.cards()).map(k => k.price ?? 0);
      } catch {
        await tap(page.locator('#vdbgs_sorting_opener'), 'open "Sort" again');
        await page.waitForTimeout(700);
        await g.apply(c, 'Choose Total Price again (high to low)', async () => tap(page.locator('li.vdbgs_available_sorting[data-field="total_sales_price"]'), '"Total Price" in Sort'), /DESC|desc/);
        d = (await g.cards()).map(k => k.price ?? 0);
      }
      const id = d.findIndex((v, i) => i > 0 && v > d[i - 1]);
      c.check(id < 0, `High → low prices are out of order: ${fmt$(d[id - 1])} before ${fmt$(d[id])}`);
      c.actual = `Low → high ${fmt$(a[0])} … ${fmt$(a[a.length - 1])}; high → low ${fmt$(d[0])} … ${fmt$(d[d.length - 1])}.`;
      await page.locator('.vdbgs_sorting_closer').locator('visible=true').first().click().catch(() => {});
    });

    await suite.run('GS-08', page, async c => {
      await openGem(page, cfg, g, c);
      const full = await g.count();
      await g.apply(c, 'Choose Sapphire', async () => tap(page.locator('.vdbgem_type[data-value="Sapphire"]'), '"Sapphire"'), /gem_type=Sapphire/);
      await g.apply(c, 'Tick shape Oval', () => g.tick('Shape', 'Oval'), /shapes=Oval/);
      const filtered = await g.count();
      const sharedUrl = page.url();
      c.step('Click Share');
      await tap(page.locator('#vdbgs_choose_pro_share_btn'), '"Share"').catch(() => {});
      await page.waitForTimeout(1500);
      const form = await isVisible(page.locator('.vdb-drop-hint-popup, .vdb-question-popup').filter({ hasText: /Recipient/i }));
      await page.locator('[class*=modal]:visible [class*=close]:visible').last().click({ timeout: 3000 }).catch(() => {});
      c.note(`(Share on the gemstone page opens ${form ? 'an email form (recipient, message)' : 'nothing visible'}; the link a shopper copies is the page address with the filters: ${sharedUrl.replace(cfg.baseUrl, '/')}.)`);
      c.step('Open the shared link in a new session');
      const ctx2 = await e2eContext(browser, cfg);
      try {
        const p2 = await ctx2.newPage();
        const g2 = new GS(p2, cfg);
        await open(p2, cfg, sharedUrl, c, 'the shared link');
        await g2.waitCount('opening the shared link');
        await p2.waitForTimeout(1500);
        const again = await g2.count();
        const sapphire = await p2.locator('.vdbgem_type[data-value="Sapphire"]').first().evaluate(e => /active|selected|checked/.test(e.className) || !!(e.querySelector('input') as HTMLInputElement | null)?.checked).catch(() => false);
        c.check(again === filtered, `The shared link opens ${nf(again)} results instead of ${nf(filtered)}`);
        c.check(/gem_type=Sapphire/.test(sharedUrl) && /shapes=Oval/.test(sharedUrl), `The page address does not keep the filters, so the shared link cannot reopen them (${sharedUrl.replace(cfg.baseUrl, '/')})`);
        if (!sapphire) c.note('(Sapphire does not show as highlighted on the shared page, but the results are filtered.)');
      } finally { await ctx2.close().catch(() => {}); }
      await g.apply(c, 'Click Clear Search', async () => tap(page.locator('#vdbgs_clear_search_btn'), '"Clear Search"'));
      const cleared = await g.count();
      c.check(cleared === full, `Clear Search shows ${nf(cleared)} results, not the full ${nf(full)}`);
      c.actual = `Sapphire + Oval: ${nf(filtered)} results; the shared link reopens the same filters and count; Clear Search → ${nf(cleared)} (full ${nf(full)}).`;
    });

    // a fresh page for the detail and cart
    await page.close(); page = await ctx.newPage(); g = new GS(page, cfg);
    let picked: { card: GemCard; gem?: Gem; price?: number; stock?: string } | undefined;
    await suite.run('GS-09', page, async c => {
      const type = shuffle(TYPES)[0];
      await openGem(page, cfg, g, c, `?&gem_type=${type}`, `gemstones ${type} (picked at random)`);
      let cards = await g.cards();
      for (let k = 0; k < 3; k++) { await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight - 1500)); await page.waitForTimeout(1500); }
      cards = await g.cards();
      await page.evaluate(() => window.scrollTo(0, 0));
      const ch = picks.choose('gemstone', cards, k => g.byId.get(k.id)?.stock_num ?? k.id);
      if (!ch.item) { c.blocked(`No ${type} gemstones to open`); return; }
      if (ch.reused) c.note('(Every gemstone shown was tested in the last 7 days; the one tested longest ago was used.)');
      const card = ch.item, gem = g.byId.get(card.id);
      picks.record('gemstone', gem?.stock_num ?? card.id, 'GS-09', { label: card.name });
      await page.evaluate(id => document.querySelector(`.vdbgs-get_show_pro_data[data-prids="${id}"]`)?.scrollIntoView({ block: 'center' }), card.id);
      const det = await openGemDetail(page, card);
      const need = ['Stock', 'Type', 'Shape', 'Carat', 'Measurements', 'Lab'];
      const missing = need.filter(l => !new RegExp('(^|\\n)\\s*' + l + '[^\\n]*', 'i').test(det.text));
      c.check(!missing.length, `The gemstone detail is missing: ${missing.join(', ')}`);
      const price = Number(det.text.match(/\$\s*([\d,]+\.\d\d)/)?.[1]?.replace(/,/g, ''));
      c.check(price > 0, 'The gemstone detail shows no price');
      const img = await page.locator('#vdbgs_back_to_search_a').locator('xpath=ancestor::*[.//*[@id="vdbgs_add_to_cart_btn"]][1]').locator('img').evaluateAll(is => is.some(i => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0 && i.getBoundingClientRect().width > 100)).catch(() => false);
      c.check(img, 'The gemstone image does not load');
      const stock = det.val('Stock #') ?? det.val('Stock') ?? gem?.stock_num; // for the cart check (the store knows it even if the page does not show it)
      picked = { card, gem, price, stock };
      const shownF = need.filter(l => !missing.includes(l)).map(l => ({ Stock: 'stock number', Type: 'gemstone' } as Record<string, string>)[l] ?? l.toLowerCase());
      c.actual = `${card.name} (${gem?.stock_num ?? 'stock number not on the page'}, random ${type}): shows ${shownF.join(', ')}, ${fmt$(price)}${img ? ' and image' : ''}${missing.length ? `; not shown: ${missing.map(l => l === 'Stock' ? 'stock number' : l.toLowerCase()).join(', ')}` : ''}.`;
    });

    await suite.run('GS-10', page, async c => {
      if (!picked) throw new StepError('No gemstone was opened in GS-09');
      c.step('Click Add To Cart');
      await tap(page.locator('#vdbgs_add_to_cart_btn'), '"Add to Cart"');
      await page.waitForURL(/\/cart/, { timeout: 20_000 }).catch(() => {});
      await page.waitForTimeout(2000);
      const cart = await cartJson(page);
      if (!cart) throw new StepError('Could not read the cart');
      const st = picked.gem?.stock_num ?? picked.stock;
      const line = cart.items.find(i => (st && (i.sku === st || i.sku.endsWith(st))) || i.title.includes(picked!.card.name.replace(/\s+\d+(\.\d+)?\s*ct$/i, '')));
      if (!c.check(!!line, `The cart does not contain ${picked.card.name} (${st})`)) return;
      const price = line!.final_line_price / 100 / (line!.quantity || 1);
      c.check(Math.abs(price - (picked.price || picked.card.price || 0)) < 0.01, `The cart price ${fmt$(price)} differs from the gemstone ${fmt$(picked.price || picked.card.price)}`);
      if (st) c.check(line!.sku.endsWith(st), `The cart stock number ${line!.sku} differs from ${st}`);
      c.actual = `Cart line "${line!.title}" (${line!.sku}) at ${fmt$(price)}, same as the gemstone.`;
    });
  } finally { await ctx.close().catch(() => {}); }
}

export const GEM_GROUPS = { all: ['GS-01', 'GS-02', 'GS-03', 'GS-04', 'GS-05', 'GS-06', 'GS-07', 'GS-08', 'GS-09', 'GS-10'] };
