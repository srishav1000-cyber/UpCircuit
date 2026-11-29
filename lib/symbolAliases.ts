// Indian-market short forms → NSE tickers (one alias may mean several stocks), plus 1-click preset packs. Pure.
export const SHORT_FORMS: Record<string, string[]> = {
  ril: ['RELIANCE'], reliance: ['RELIANCE'],
  sbi: ['SBIN'], sbin: ['SBIN'],
  hdfc: ['HDFCBANK'],
  icici: ['ICICIBANK'],
  infy: ['INFY'], infosys: ['INFY'],
  tata: ['TATAMOTORS', 'TATASTEEL', 'TCS'],
  airtel: ['BHARTIARTL'],
  kotak: ['KOTAKBANK'],
  bajaj: ['BAJFINANCE', 'BAJAJ-AUTO'],
  lt: ['LT'], lnt: ['LT'],
  hul: ['HINDUNILVR'],
  kl: ['KALYANKJIL', 'KPITTECH'],
};

export const PRESETS: { id: string; label: string; symbols: string[] }[] = [
  { id: 'nifty-leaders', label: 'Nifty Leaders', symbols: ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'ICICIBANK', 'SBIN', 'BHARTIARTL', 'LT'] },
  { id: 'psu-banks', label: 'PSU Banks', symbols: ['SBIN', 'BANKBARODA', 'PNB', 'CANBK', 'UNIONBANK', 'INDIANB', 'BANKINDIA', 'IOB'] },
  // 'Circuit Movers' has no fixed list: it is filled from the stocks currently in the Circuit Hit Log
  { id: 'circuit-movers', label: 'Circuit Movers', symbols: [] },
];

/** tickers a typed short form stands for (only those that exist in the master when `has` is given) */
export function resolveShortForm(q: string, has?: (symbol: string) => boolean): string[] {
  const t = q.trim().toLowerCase();
  const hit = SHORT_FORMS[t];
  if (!hit) return [];
  return has ? hit.filter(has) : hit;
}

export interface Suggestion { symbol: string; name: string; via?: 'alias' }
/** alias matches first (exact short form, then alias prefixes ≥2 chars), then the fuzzy search; de-duplicated and capped */
export function suggestSymbols(q: string, search: (q: string, n: number) => { symbol: string; name: string }[], nameOf: (s: string) => string | undefined, has: (s: string) => boolean, max = 8): Suggestion[] {
  const t = q.trim().toLowerCase();
  if (!t) return [];
  const out: Suggestion[] = [];
  const seen = new Set<string>();
  const add = (symbol: string, name: string, via?: 'alias') => { if (!seen.has(symbol) && out.length < max) { seen.add(symbol); out.push({ symbol, name, ...(via ? { via } : {}) }); } };
  for (const s of resolveShortForm(t, has)) add(s, nameOf(s) ?? s, 'alias');
  if (t.length >= 2) for (const [k, v] of Object.entries(SHORT_FORMS)) if (k !== t && k.startsWith(t)) for (const s of v) if (has(s)) add(s, nameOf(s) ?? s, 'alias');
  for (const r of search(t, max)) add(r.symbol, r.name);
  return out;
}
