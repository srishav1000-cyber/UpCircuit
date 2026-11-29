// Actual circuit-hit detection for the Circuit Hit Log / global alert stack. Pure: no DOM, no clock.
// A stock is "at circuit" when |change| has reached its band (5 / 10 / 20 %) minus a 0.05 % tolerance — the same tick the exchange prints
// ("+5.00%"). Exchange limits (SmartAPI) are used when known; otherwise the band is inferred and a tight upper tolerance avoids
// mis-flagging e.g. +5.2 % on a 20 % stock as a 5 % circuit.
import { CIRCUIT_BANDS, circuitHit, limitPrice, type CircuitDir, type CircuitHit, type CircuitQuote } from './circuit';

export const HIT_TOL_PCT = 0.05;
export type HitProvenance = 'live' | 'session-close' | 'demo' | 'simulator';

export function detectHit(q: CircuitQuote): CircuitHit | null {
  if (!(q.ltp > 0) || !(q.prevClose > 0)) return null;
  if (q.bandKnown && q.upperCircuit && q.lowerCircuit) return circuitHit(q);
  const pct = (q.ltp / q.prevClose - 1) * 100;
  const dir: CircuitDir = pct >= 0 ? 'upper' : 'lower';
  const a = Math.abs(pct);
  // highest band that has been reached, within tolerance on both sides
  for (const band of [...CIRCUIT_BANDS].reverse()) {
    if (a >= band - HIT_TOL_PCT - 1e-9 && a <= band + HIT_TOL_PCT + 1e-9) {
      return { symbol: q.symbol, dir, band, ltp: q.ltp, limit: limitPrice(q.prevClose, band, dir), pct, exact: false };
    }
  }
  return null;
}

export interface HitEntry {
  key: string;
  symbol: string;
  name?: string;
  exch: 'NSE' | 'BSE';
  dir: CircuitDir;
  band: number;
  ltp: number;
  limit: number;
  pct: number;
  volume: number;
  /** epoch ms of the detection */
  at: number;
  provenance: HitProvenance;
}

const IST = 330 * 60_000;
export const istDay = (ms: number) => new Date(ms + IST).toISOString().slice(0, 10);
/** "29 Nov 2026, 14:03:07 IST" */
export function istStamp(ms: number): string {
  const d = new Date(ms + IST);
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())} ${mon} ${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} IST`;
}
/** dedupe key: one entry per symbol · direction · band · IST day (simulator runs are keyed by their own time so every run logs) */
export const hitKey = (symbol: string, dir: CircuitDir, band: number, at: number, provenance: HitProvenance) =>
  `${symbol}|${dir}|${band}|${istDay(at)}${provenance === 'simulator' ? `|${at}` : ''}|${provenance === 'demo' ? 'd' : provenance === 'simulator' ? 's' : 'r'}`;
export const PROVENANCE_LABEL: Record<HitProvenance, string> = { live: 'LIVE', 'session-close': 'SESSION CLOSE', demo: 'DEMO', simulator: 'SIMULATOR' };
