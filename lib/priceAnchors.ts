// Price anchors for every offline / off-market / demo generator (pure + a thin localStorage wrapper).
//
// A synthetic price must never wander away from where the stock really trades, so every generator anchors on
//     cachedRealPrice ?? baselinePrice
// where cachedRealPrice is the last REAL quote this browser fetched (localStorage `upcircuit_price_anchors_v1`) and baselinePrice is the
// illustrative late-November-2026 map below (a cold browser has nothing cached). Baselines are NOT quotes: they only keep demo data in a
// believable range, and everything built on them is labelled as demo data in the UI.
import { hash32, rng } from './offlineDemoRng';

export const ANCHOR_KEY = 'upcircuit_price_anchors_v1';
export const MAX_ANCHORS = 800;
/** synthetic intraday prices stay within this fraction of the anchor (±1.8 %); anything checked against the anchor allows ±2 % */
export const INTRADAY_BAND_PCT = 1.8;
export const ANCHOR_CLAMP_PCT = 2;

/** Presenter-supplied late-November-2026 reference levels (₹). Edit here if your reference date differs. */
export const BASELINE: Record<string, number> = {
  RELIANCE: 1361, TCS: 4150, INFY: 1880, HDFCBANK: 1740, ICICIBANK: 1290, BHARTIARTL: 1580, SBIN: 825, ITC: 475, LT: 3590, HINDUNILVR: 2480,
  NIFTY: 25663.32, SENSEX: 83217.76, BANKNIFTY: 63022.34, INDIAVIX: 16.49,
};

/** price band (₹) by sector keyword for symbols with no entry above: seeded, deterministic, and realistic for NSE large / mid caps */
const SECTOR_BAND: [RegExp, number, number][] = [
  [/bank|financ|nbfc|insur/i, 150, 1900],
  [/it\b|software|tech/i, 450, 4600],
  [/pharma|health/i, 450, 2600],
  [/auto/i, 250, 3600],
  [/fmcg|consumer/i, 200, 2900],
  [/metal|mining|steel/i, 90, 950],
  [/oil|gas|energy|power|util/i, 70, 950],
  [/cement|infra|construction|capital goods|industrial/i, 250, 3400],
];
const DEFAULT_BAND: [number, number] = [120, 2600];
const tick = (p: number) => Math.max(0.05, Math.round(p / 0.05) * 0.05);

/** Deterministic illustrative price for a symbol: the supplied map, else a seeded value inside its sector's band. */
export function baselinePrice(symbol: string, sector = ''): number {
  const b = BASELINE[symbol];
  if (b) return b;
  const [lo, hi] = SECTOR_BAND.find(([re]) => re.test(sector))?.slice(1) as [number, number] ?? DEFAULT_BAND;
  const r = rng(hash32(`px|${symbol}`))();
  return tick(lo * Math.exp(r * Math.log(hi / lo)));
}

export interface AnchorRec { p: number; t: number }
export type Anchors = Record<string, AnchorRec>;
const good = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

export function parseAnchors(raw: string | null): Anchors {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as Record<string, Partial<AnchorRec>>;
    const out: Anchors = {};
    for (const [k, r] of Object.entries(v ?? {})) if (good(r?.p) && good(r?.t)) out[k] = { p: r.p, t: r.t };
    return out;
  } catch {
    return {};
  }
}

/** Merge fresh real prices into the cache; keeps the MAX_ANCHORS most recent. */
export function mergeAnchors(prev: Anchors, rows: { symbol: string; ltp: number }[], now = Date.now()): Anchors {
  const next: Anchors = { ...prev };
  for (const r of rows) if (r && typeof r.symbol === 'string' && good(r.ltp)) next[r.symbol] = { p: r.ltp, t: now };
  const keys = Object.keys(next);
  if (keys.length <= MAX_ANCHORS) return next;
  keys.sort((a, b) => next[b].t - next[a].t);
  return Object.fromEntries(keys.slice(0, MAX_ANCHORS).map((k) => [k, next[k]]));
}

export function loadAnchors(): Anchors {
  try {
    return parseAnchors(localStorage.getItem(ANCHOR_KEY));
  } catch {
    return {};
  }
}
/** Persist (best effort) and return the merged map. */
export function saveAnchors(rows: { symbol: string; ltp: number }[], now = Date.now(), prev: Anchors = loadAnchors()): Anchors {
  const next = mergeAnchors(prev, rows, now);
  try {
    localStorage.setItem(ANCHOR_KEY, JSON.stringify(next));
  } catch { /* storage blocked / full: the in-memory map still works */ }
  return next;
}

/** cachedRealPrice ?? baselinePrice */
export const anchorPrice = (symbol: string, anchors: Anchors | undefined, sector = ''): number => anchors?.[symbol]?.p ?? baselinePrice(symbol, sector);

/** keep `price` within ±pct % of `anchor` */
export const clampToAnchor = (price: number, anchor: number, pct = ANCHOR_CLAMP_PCT): number => Math.min(anchor * (1 + pct / 100), Math.max(anchor * (1 - pct / 100), price));

let pending: Anchors | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
export const ANCHOR_WRITE_MS = 8_000;
/** Debounced persistence: at most one localStorage write per ANCHOR_WRITE_MS no matter how often it is called (latest map wins). */
export function scheduleAnchorSave(next: Anchors, delay = ANCHOR_WRITE_MS): void {
  pending = next;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const v = pending; pending = null;
    if (!v) return;
    try { localStorage.setItem(ANCHOR_KEY, JSON.stringify(v)); } catch { /* storage blocked / full */ }
  }, delay);
}
