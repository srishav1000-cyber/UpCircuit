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

export type OfflineKind = 'saved' | 'demo';
export interface OfflineInfo {
  kind: OfflineKind;
  /** epoch ms of the saved snapshot (kind 'saved'); 0 for demo data */
  at: number;
}

export const DEMO_LABEL = 'Offline Demo Data';
export const DEMO_DISCLOSURE = 'Offline demo data: deterministic simulated prices and charts for demonstration. These are not market prices.';
export const SAVED_DISCLOSURE = 'Offline: showing the last saved real market snapshot. Stocks and charts it does not contain use labelled demo data.';

const MIN = 60_000;
const DAY = 86_400_000;
export const DEMO_MAX_MOVE_PCT = 2.5;
const INDEX_BASE: Record<string, number> = { NIFTY: 24000, SENSEX: 79000, BANKNIFTY: 52000, INDIAVIX: 14 };

/** FNV-1a string hash → uint32 */
export function hash32(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
/** mulberry32 */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = s;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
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

/** Deterministic quote rows for `instruments` (+ the four index ids when `withIndices`). */
export function demoRows(instruments: Pick<Instrument, 'symbol' | 'sector'>[], now: number, withIndices = true): YahooRow[] {
  const at = lastSessionClose(now);
  const rows: YahooRow[] = [];
  if (withIndices) {
    for (const [id, base] of Object.entries(INDEX_BASE)) {
      const r = rng(hash32(id));
      const pct = (r() - 0.5) * 1.6;
      const prev = id === 'INDIAVIX' ? base : Math.round(base * (0.985 + r() * 0.03) * 100) / 100;
      rows.push({ symbol: id, ltp: Math.round(prev * (1 + pct / 100) * 100) / 100, prevClose: prev, isIndex: true });
    }
  }
  for (const ins of instruments) {
    const r = rng(hash32(ins.symbol));
    const price = tick(40 * Math.exp(r() * Math.log(150))); // 40 … 6 000
    const pct = Math.max(-DEMO_MAX_MOVE_PCT, Math.min(DEMO_MAX_MOVE_PCT, (r() - 0.5) * 5));
    const prev = tick(price / (1 + pct / 100));
    const open = tick(prev * (1 + (r() - 0.5) * 0.008));
    const hi = tick(Math.max(price, open, prev) * (1 + r() * 0.003));
    const lo = tick(Math.min(price, open, prev) * (1 - r() * 0.003));
    const avgVolume = Math.round(2e5 * Math.exp(r() * Math.log(60)));
    const sharesCr = Math.round((5 + r() * 800) * 10) / 10;
    rows.push({ symbol: ins.symbol, ltp: price, prevClose: prev, open, high: hi, low: lo, volume: Math.round(avgVolume * (0.55 + r() * 0.9)), avgVolume, sharesCr, mcapCr: Math.round(price * sharesCr), dividendYield: Math.round(r() * 300) / 100, marketTime: at });
  }
  return rows;
}

/** One quote row for a single symbol (used for symbols a saved snapshot does not contain). */
export const demoRowFor = (symbol: string, now: number): YahooRow => demoRows([{ symbol, sector: 'Others' }], now, false)[0];

const VOL: Record<string, number> = { intraday: 0.0006, daily: 0.011, weekly: 0.026, monthly: 0.058 };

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
  for (let i = times.length - 1; i > 0; i--) closes[i - 1] = Math.max(0.05, closes[i] / (1 + (r() + r() + r() - 1.5) * vol * 1.6));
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
  if (o.kind === 'demo') return DEMO_DISCLOSURE;
  const when = new Date(o.at).toLocaleString('en-IN', { timeZone: tz, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  return `Offline: showing the last saved real snapshot from ${when} IST. Stocks and charts it does not contain use labelled demo data.`;
}
