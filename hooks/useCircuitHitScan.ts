'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { isMarketOpen, type MarketEngine } from '@/lib/market';
import { detectHit, hitKey, type HitEntry, type HitProvenance } from '@/lib/circuitHits';
import { getHitLog, publishHits, subscribeHits } from '@/lib/circuitBus';

/** hit log (reactive) from the shared bus */
export function useHitLog(): HitEntry[] {
  return useSyncExternalStore(subscribeHits, getHitLog, getHitLog);
}

/**
 * Scans EVERY quote (not only the watchlist) on the initial snapshot, each live / demo tick and each Demo Circuit Simulator run, and logs
 * stocks sitting on a 5/10/20 % limit. `simulatorSymbols` = symbols the ⚡ simulator is driving.
 */
export function useCircuitHitScan(engine: MarketEngine, version: number, demo: boolean) {
  useEffect(() => {
    const now = Date.now();
    const open = isMarketOpen(now);
    const hits: HitEntry[] = [];
    engine.quotes.forEach((q, symbol) => {
      const h = detectHit(q);
      if (!h) return;
      const provenance: HitProvenance = engine.isDemo(symbol) ? 'simulator' : demo || engine.fallback.has(symbol) ? 'demo' : open ? 'live' : 'session-close';
      hits.push({ key: hitKey(symbol, h.dir, h.band, now, provenance), symbol, name: q.name, exch: q.exch ?? 'NSE', dir: h.dir, band: h.band, ltp: h.ltp, limit: h.limit, pct: h.pct, volume: q.volume ?? 0, at: q.marketTime && provenance === 'session-close' ? q.marketTime : now, provenance });
    });
    if (hits.length) publishHits(hits);
  }, [version, engine, demo]);
}
