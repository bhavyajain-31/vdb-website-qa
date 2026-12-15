// Rotation memory for Phase 3: which ring settings, diamonds, lab-grown diamonds and gemstones were tested,
// so each run picks new ones at random and nothing is picked again within 7 days.
// Kept next to the link-check progress (state/e2e-picks.json), so it survives between runs:
// on GitHub Actions through the same cache as the progress file, on a server as a normal file.
import fs from 'node:fs';
import path from 'node:path';
import type { Config } from '../config.js';

export type PickKind = 'setting' | 'diamond' | 'labgrown' | 'gemstone' | 'config';

export interface PickEntry { kind: PickKind; id: string; at: string; run: string; caseId: string; brand?: string; label?: string }
interface PickFile { runs: number; log: PickEntry[] }

/** Vendors of the ring settings (vendor id → brand). */
export const VENDORS: { id: number; brand: 'VDB' | 'MLK' | 'SB' | 'ST' }[] = [
  { id: 240081, brand: 'VDB' },
  { id: 152205, brand: 'MLK' },
  { id: 242111, brand: 'SB' },
  { id: 31850, brand: 'ST' },
];
export const brandOf = (vendorId: number | string) => VENDORS.find(v => String(v.id) === String(vendorId))?.brand;

/** Brand style rotation: slot A, B, C in turn, one slot per run. Every brand-style is covered every 3 runs. */
export const SLOTS: Record<'A' | 'B' | 'C', [string, string]> = { A: ['Halo', 'Solitaire'], B: ['Accented', 'Bezel Set'], C: ['Three Stone', 'Side Stone'] };

const DAY = 86_400_000;

export class Picks {
  private data: PickFile;
  private file: string;
  readonly run: string;
  /** Picks made in this run (for the report). */
  readonly thisRun: PickEntry[] = [];
  readonly days: number;

  constructor(cfg: Config, days = 7) {
    this.file = path.join(path.dirname(cfg.stateFile), 'e2e-picks.json');
    this.days = days;
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.data = { runs: 0, log: [] }; }
    if (!Array.isArray(this.data.log)) this.data.log = [];
    // forget anything older than 30 days (the rule only needs 7)
    const keep = Date.now() - 30 * DAY;
    this.data.log = this.data.log.filter(e => Date.parse(e.at) >= keep);
    this.run = new Date().toISOString();
  }

  /** Number of runs before this one (decides the brand-style slot). */
  get runNumber() { return this.data.runs; }
  get slot(): 'A' | 'B' | 'C' { return (['A', 'B', 'C'] as const)[this.data.runs % 3]; }

  /** Ids of this kind tested in the last `days` days (including earlier in this run). */
  recent(kind: PickKind): Set<string> {
    const from = Date.now() - this.days * DAY;
    return new Set(this.data.log.filter(e => e.kind === kind && Date.parse(e.at) >= from).map(e => e.id));
  }

  /** When an id was last tested (for the "pool used up" note). */
  lastUsed(kind: PickKind, id: string): number {
    let t = 0;
    for (const e of this.data.log) if (e.kind === kind && e.id === id) t = Math.max(t, Date.parse(e.at));
    return t;
  }

  /**
   * Picks one item at random among those not tested in the last 7 days.
   * If every candidate was tested recently, it takes the one tested longest ago and says so (`reused`).
   */
  choose<T>(kind: PickKind, items: T[], key: (t: T) => string): { item?: T; fresh: number; reused: boolean } {
    const uniq = [...new Map(items.filter(i => key(i)).map(i => [key(i), i])).values()];
    const used = this.recent(kind);
    const fresh = uniq.filter(i => !used.has(key(i)));
    if (fresh.length) return { item: fresh[Math.floor(Math.random() * fresh.length)], fresh: fresh.length, reused: false };
    if (!uniq.length) return { fresh: 0, reused: false };
    const oldest = [...uniq].sort((a, b) => this.lastUsed(kind, key(a)) - this.lastUsed(kind, key(b)))[0];
    return { item: oldest, fresh: 0, reused: true };
  }

  record(kind: PickKind, id: string, caseId: string, extra: { brand?: string; label?: string } = {}) {
    const e: PickEntry = { kind, id, at: new Date().toISOString(), run: this.run, caseId, ...extra };
    this.data.log.push(e);
    this.thisRun.push(e);
    this.save();
  }

  /** Called once at the end of a run: moves the brand-style slot on. */
  finishRun() { this.data.runs++; this.save(); }

  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
}

/** A random whole number from 1 to n. */
export const rnd = (n: number) => 1 + Math.floor(Math.random() * Math.max(1, n));
export const shuffle = <T>(xs: T[]) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
