// Market-cap tier (Large / Mid / Small) that is the SAME in Live, Saved Snapshot and Demo modes.
// mcap = LTP × shares, so a stock within ~2 % of a threshold would flip tier between modes (demo prices sit within ±1.8 % of anchors, live prices move).
// A tier is therefore sticky: once classified it only changes when the cap moves more than HYST beyond the threshold. Missing caps keep the last tier.
import { CAP_THRESHOLDS, capClass, type CapClass } from './analytics';

export const CAP_HYST = 0.05;
export type CapStore = Map<string, CapClass>;
const shared: CapStore = new Map();

export function capTier(symbol: string, mcapCr: number, store: CapStore = shared): CapClass {
  const prev = store.get(symbol);
  if (!(mcapCr > 0)) return prev ?? 'Small';
  const raw = capClass(mcapCr);
  if (!prev || prev === raw) { store.set(symbol, raw); return raw; }
  const rank = { Small: 0, Mid: 1, Large: 2 } as const;
  if (Math.abs(rank[raw] - rank[prev]) >= 2) { store.set(symbol, raw); return raw; } // jumped two tiers: not a boundary wobble
  const up = rank[raw] > rank[prev];
  const edge = (up ? rank[prev] : rank[raw]) === 0 ? CAP_THRESHOLDS.mid : CAP_THRESHOLDS.large; // boundary between the two adjacent tiers
  if (up ? mcapCr >= edge * (1 + CAP_HYST) : mcapCr <= edge * (1 - CAP_HYST)) { store.set(symbol, raw); return raw; }
  return prev;
}

export function capCounts(quotes: Iterable<{ symbol: string; mcapCr: number }>, store: CapStore = shared): { All: number; Large: number; Mid: number; Small: number } {
  const c = { All: 0, Large: 0, Mid: 0, Small: 0 };
  for (const q of quotes) { c.All++; c[capTier(q.symbol, q.mcapCr, store)]++; }
  return c;
}

export const universeTooltip = (tracked: number, universe: number) => `${tracked.toLocaleString('en-IN')} tracked liquid equities · Search all ${universe.toLocaleString('en-IN')} NSE+BSE stocks above`;
