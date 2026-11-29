// Offline / off-market defense fallback (pure, deterministic — no Math.random, no I/O).
//
// Order of preference when the terminal cannot reach any market source:
//   1. the last saved REAL snapshot (lib/snapshotCache.ts)  → labelled "saved snapshot"
//   2. this module's deterministic DEMO data                → labelled "offline demo data — not market prices"
// Demo prices are a pure function of (symbol); they are bounded to ±2.5 % so no circuit alert is ever raised, and every surface that
// shows them carries the OfflineBanner. Nothing here is ever sent to Supabase, e-mailed, pushed or logged as a tick.
import { IST_OFFSET, TF_CONFIG } from './market';
import type { Candle, Instrument, Timeframe } from './types';
import type { YahooRow } from './yahooData';
import { hash32, rng } from './offlineDemoRng';
import { INTRADAY_BAND_PCT, anchorPrice, type Anchors } from './priceAnchors';

export type OfflineKind = 'saved' | 'demo';
/** why the terminal is on fallback data: no network / feed ('offline'), the presenter's Live/Demo switch ('manual'), or the feed answered but left gaps off-market ('gaps') */
export type OfflineReason = 'offline' | 'manual' | 'gaps';
export interface OfflineInfo {
  kind: OfflineKind;
  /** epoch ms of the saved snapshot (kind 'saved'); 0 for demo data */
  at: number;
  reason?: OfflineReason;
}

export const DEMO_LABEL = 'Offline Demo Data';
/** Footer provenance line: always matches what the screen is showing (Live feed / Saved Snapshot / Demo). */
export function footerProvenance(mode: 'live' | 'delayed' | string, o: OfflineInfo | null): string {
  const tail = 'Fundamentals not available from the feed show N/A. Not investment advice.';
  if (o?.kind === 'demo') return `[${o.reason === 'manual' ? 'Anchored Demo Data' : 'Offline Demo Data'}] Prices are simulated around the last real quote or a late-Nov-2026 baseline — not market data. ${tail}`;
  if (o?.kind === 'saved') return `[Saved Snapshot] Real prices from your last session${o.reason === 'gaps' ? ', with labelled demo data where the feed returned nothing' : ''}. ${tail}`;
  return mode === 'live' ? `Prices streamed via Angel One SmartAPI. ${tail}` : `Prices are real NSE session data (Yahoo, delayed). ${tail}`;
}

export const DEMO_DISCLOSURE = 'Offline demo data: deterministic simulated prices and charts for demonstration. These are not market prices.';
export const SAVED_DISCLOSURE = 'Offline: showing the last saved real market snapshot. Stocks and charts it does not contain use labelled demo data.';

const MIN = 60_000;
const DAY = 86_400_000;
/** demo quotes sit within this % of their anchor (see lib/priceAnchors.ts: cachedRealPrice ?? baselinePrice) */
export const DEMO_MAX_MOVE_PCT = INTRADAY_BAND_PCT;
const INDEX_IDS = ['NIFTY', 'SENSEX', 'BANKNIFTY', 'INDIAVIX'];

export { hash32, rng };
const tick = (p: number) => Math.max(0.05, Math.round(p / 0.05) * 0.05);

const istParts = (ms: number) => {
  const d = new Date(ms + IST_OFFSET * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), dow: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
};
/** epoch ms of IST midnight on the given day index (days since 1970, IST) */
const istMidnight = (dayIdx: number) => dayIdx * DAY - IST_OFFSET * 1000;
const dayIdxOf = (ms: number) => Math.floor((ms + IST_OFFSET * 1000) / DAY);
const isWeekdayIdx = (idx: number) => {
  const dow = new Date(idx * DAY).getUTCDay();
  return dow >= 1 && dow <= 5;
};

/** Epoch ms of the most recent 15:30 IST weekday close at or before `now`. */
export function lastSessionClose(now: number): number {
  let idx = dayIdxOf(now);
  for (let i = 0; i < 10; i++, idx--) {
    if (!isWeekdayIdx(idx)) continue;
    const close = istMidnight(idx) + (15 * 60 + 30) * MIN;
    if (close <= now) return close;
  }
  return now;
}

/** Deterministic quote rows for `instruments` (+ the four index ids when `withIndices`), every price anchored on `cachedRealPrice ?? baselinePrice`. */
export function demoRows(instruments: Pick<Instrument, 'symbol' | 'sector'>[], now: number, withIndices = true, anchors?: Anchors): YahooRow[] {
  const at = lastSessionClose(now);
  const rows: YahooRow[] = [];
  if (withIndices) {
    for (const id of INDEX_IDS) {
      const r = rng(hash32(id));
      const prev = anchorPrice(id, anchors);
      const pct = (r() - 0.5) * 1.2; // ±0.6 %
      rows.push({ symbol: id, ltp: Math.round(prev * (1 + pct / 100) * 100) / 100, prevClose: Math.round(prev * 100) / 100, isIndex: true });
    }
  }
  for (const ins of instruments) {
    const r = rng(hash32(ins.symbol));
    const anchor = anchorPrice(ins.symbol, anchors, ins.sector);
    const sign = r() < 0.5 ? -1 : 1;
    const pct = sign * (0.3 + r() * (INTRADAY_BAND_PCT - 0.3));     // 0.3 … 1.8 % either way: the day's move around the anchor
    const prev = tick(anchor);
    const price = tick(anchor * (1 + pct / 100));
    const open = tick(prev * (1 + (r() - 0.5) * 0.006));
    const hi = tick(Math.max(price, open, prev) * (1 + r() * 0.002));
    const lo = tick(Math.min(price, open, prev) * (1 - r() * 0.002));
    const avgVolume = Math.round(2e5 * Math.exp(r() * Math.log(60)));
    const sharesCr = Math.round((5 + r() * 800) * 10) / 10;
    rows.push({ symbol: ins.symbol, ltp: price, prevClose: prev, open, high: hi, low: lo, volume: Math.round(avgVolume * (0.55 + r() * 0.9)), avgVolume, sharesCr, mcapCr: Math.round(price * sharesCr), dividendYield: Math.round(r() * 300) / 100, marketTime: at });
  }
  return rows;
}

/** Demo tick stream cadence (ms) — hooks/useMarket.ts steps every demo quote once per interval while Demo mode is on. */
export const DEMO_TICK_MS = 1500;
/** per-step noise as a fraction of the anchor, and the pull back toward it (keeps the walk smooth and mean-reverting) */
const STEP_NOISE = 0.0007;
const STEP_PULL = 0.03;
/**
 * One step of the simulated tick stream — PURE and deterministic in (symbol, seq): a smooth mean-reverting walk around `anchor`
 * (cachedRealPrice ?? baselinePrice), hard-clamped to anchor ±bandPct %. It never reads or writes the stored anchors / snapshots.
 */
export function demoStep(symbol: string, price: number, anchor: number, seq: number, bandPct = INTRADAY_BAND_PCT, isIndex = false): number {
  if (!(anchor > 0) || !(price > 0)) return price;
  const r = rng(hash32(`${symbol}#${seq}`));
  const noise = r() + r() - 1; // triangular −1…1: mostly small steps
  const next = price + (anchor - price) * STEP_PULL + anchor * STEP_NOISE * noise;
  const lo = anchor * (1 - bandPct / 100), hi = anchor * (1 + bandPct / 100);
  const c = Math.min(hi, Math.max(lo, next));
  return isIndex ? Math.round(c * 100) / 100 : Math.min(hi, Math.max(lo, tick(c)));
}

/** One quote row for a single symbol (used for symbols a saved snapshot does not contain). */
export const demoRowFor = (symbol: string, now: number, anchors?: Anchors, sector = ''): YahooRow => demoRows([{ symbol, sector }], now, false, anchors)[0];

const VOL: Record<string, number> = { intraday: 0.0006, daily: 0.011, weekly: 0.026, monthly: 0.058 };
/** how far (±%) a candle's close may stray from the price on screen, by bar kind: intraday ±1.8 %, longer ranges wider but never wild */
export const BAR_BAND_PCT: Record<string, number> = { intraday: INTRADAY_BAND_PCT, daily: 12, weekly: 22, monthly: 40 };

/** Ascending bar start times (epoch ms) ending with the last completed session / period. */
function barTimes(tf: Timeframe, now: number, n: number): number[] {
  const cfg = TF_CONFIG[tf];
  const end = lastSessionClose(now);
  const out: number[] = [];
  if (cfg.kind === 'intraday') {
    let idx = dayIdxOf(end);
    while (out.length < n && idx > dayIdxOf(end) - 400) {
      if (isWeekdayIdx(idx)) {
        const open = istMidnight(idx) + (9 * 60 + 15) * MIN;
        const day: number[] = [];
        for (let t = open; t < open + 375 * MIN; t += cfg.sec * 1000) day.push(t);
        out.unshift(...day);
      }
      idx--;
    }
  } else if (cfg.kind === 'daily') {
    for (let idx = dayIdxOf(end); out.length < n && idx > dayIdxOf(end) - 800; idx--) if (isWeekdayIdx(idx)) out.unshift(istMidnight(idx));
  } else if (cfg.kind === 'weekly') {
    let idx = dayIdxOf(end);
    while (!(new Date(idx * DAY).getUTCDay() === 1)) idx--; // Monday of the last session's week
    for (; out.length < n; idx -= 7) out.unshift(istMidnight(idx));
  } else {
    const p = istParts(end);
    for (let k = 0; out.length < n; k++) out.unshift(istMidnight(Math.floor(Date.UTC(p.y, p.m - k, 1) / DAY)));
  }
  return out.slice(-n);
}

/** Deterministic OHLCV candles ending exactly at `ltp` (IST-shifted seconds, like /api/bars). NEVER market data. */
export function demoBars(symbol: string, tf: Timeframe, ltp: number, avgVolume: number, now: number): Candle[] {
  const cfg = TF_CONFIG[tf];
  const times = barTimes(tf, now, cfg.bars);
  if (!(ltp > 0) || !times.length) return [];
  const r = rng(hash32(`${symbol}|${tf}`));
  const vol = VOL[cfg.kind] * (cfg.kind === 'intraday' ? Math.sqrt(cfg.sec / 60) : 1);
  const closes = new Array<number>(times.length);
  closes[times.length - 1] = ltp;
  const band = BAR_BAND_PCT[cfg.kind] / 100, lo = ltp * (1 - band), hi = ltp * (1 + band);
  for (let i = times.length - 1; i > 0; i--) {
    const step = closes[i] / (1 + (r() + r() + r() - 1.5) * vol * 1.6);
    closes[i - 1] = Math.min(hi, Math.max(lo, step + (ltp - step) * 0.015)); // gentle pull back to the anchor + hard clamp
  }
  const perBar = cfg.kind === 'intraday' ? (avgVolume / (375 / (cfg.sec / 60))) : cfg.kind === 'daily' ? avgVolume : cfg.kind === 'weekly' ? avgVolume * 5 : avgVolume * 21;
  return times.map((t, i) => {
    const c = closes[i];
    const o = i === 0 ? c * (1 - (r() - 0.5) * vol) : closes[i - 1];
    const u = cfg.kind === 'intraday' ? Math.abs(((t - istMidnight(dayIdxOf(t)) - 9 * 60 * MIN - 15 * MIN) / MIN) - 187.5) / 187.5 : 0.5;
    return {
      time: Math.round(t / 1000) + IST_OFFSET,
      open: Math.round(o * 100) / 100,
      high: Math.round(Math.max(o, c) * (1 + r() * vol * 0.6) * 100) / 100,
      low: Math.round(Math.min(o, c) * (1 - r() * vol * 0.6) * 100) / 100,
      close: Math.round(c * 100) / 100,
      volume: Math.round(perBar * (0.35 + u * u * 1.6) * (0.6 + r() * 0.8)),
    };
  });
}

/** One-line status for the banner / status pill. */
export function offlineText(o: OfflineInfo, tz = 'Asia/Kolkata'): string {
  if (o.reason === 'manual') return 'Anchored demo data (presenter switch): prices are simulated around the last real quote or a late-Nov-2026 baseline, within about ±2%. Not market prices — switch to Live for the real feed.';
  if (o.reason === 'gaps') {
    if (o.kind === 'demo') return 'Market closed and the live feed returned nothing: showing anchored demo data (simulated around a baseline price, not market prices).';
    return 'Market closed: real closing prices where the feed answered; symbols and charts it did not return use anchored, labelled demo data.';
  }
  if (o.kind === 'demo') return DEMO_DISCLOSURE;
  const when = new Date(o.at).toLocaleString('en-IN', { timeZone: tz, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  return `Offline: showing the last saved real snapshot from ${when} IST. Stocks and charts it does not contain use labelled demo data.`;
}
