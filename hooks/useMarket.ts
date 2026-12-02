'use client';

import { createFramePump, DOM_BATCH_MS, FREEZE_SETTLE_MS, isFrozen } from '@/lib/frameScheduler';
import { loadSnapshot, saveSnapshot } from '@/lib/snapshotCache';
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { MarketEngine, isMarketOpen, isStreamWindow, type FeedConn, type FeedMode, type LiveReason } from '@/lib/market';
import { DirectSmartApiStream, toEngineTick, type Listing, type MarketTick } from '@/lib/smartapiDirect';
import { useAuth } from '@/hooks/useAuth';
import { Replayer, TickSampler, buildReplay, tradingDateOf, type TickRow } from '@/lib/offmarketSimulation';
import type { Candle, Instrument, Timeframe } from '@/lib/types';
import type { YahooRow } from '@/lib/yahooData';
import { DEMO_TICK_MS, demoBars, demoRows, demoStep, lastSessionClose, type OfflineInfo } from '@/lib/offlineDemo';
import { anchorPrice, loadAnchors, mergeAnchors, scheduleAnchorSave, type Anchors } from '@/lib/priceAnchors';

const DEMO_KEY = 'upcircuit_demo_mode';
const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** Public SmartAPI API key (build-time). Unset → the browser never opens the socket and the app runs on delayed Yahoo data. */
const API_KEY = process.env.NEXT_PUBLIC_SMARTAPI_API_KEY;
const RETRY_COOLDOWN_MS = 5 * 60_000;

export type DataState = 'loading' | 'ok' | 'error';

const INDEX_IDS = ['NIFTY', 'SENSEX', 'BANKNIFTY', 'INDIAVIX'];
const CHUNK = 40;
const uniq = <T,>(a: T[]) => Array.from(new Set(a));

/**
 * Owns the market engine. REAL data only:
 *   • Yahoo Finance (delayed) through /api/quotes + /api/bars — the default, polled every 10 s while the market is open (60 s when closed)
 *   • Angel One SmartAPI ticks streamed DIRECTLY to this browser (lib/smartapiDirect.ts, tokens from /api/smartapi/session) —
 *     they take over price / volume / depth for the symbols they carry; any session, token or socket failure falls back to Yahoo
 * Feed mode is re-evaluated every second: live (open + ticks) · snapshot (closed + ticks) · delayed (Yahoo).
 * Nothing is generated locally: until the first Yahoo batch arrives `state` is 'loading', and if Yahoo cannot be reached it is 'error'.
 */
export function useMarket(universe: Instrument[], selected: string, watch: string[], focus: string[] = []) {
  // instant shell: the engine starts from the last saved REAL snapshot (if any), so the terminal renders before any network call returns;
  // the SmartAPI session fetch and the Yahoo quotes then run in the background and replace it (lib/snapshotCache.ts)
  const engine = useMemo(() => {
    const e = new MarketEngine(universe);
    const snap = loadSnapshot();
    if (snap) e.ingestSnapshot(snap.rows, snap.t);
    return e;
  }, [universe]);
  const [version, bump] = useReducer((x: number) => x + 1, 0);
  const [conn, setConn] = useState<FeedConn>('idle');
  const [mode, setMode] = useState<FeedMode>('delayed');
  const [liveReason, setLiveReason] = useState<LiveReason | undefined>(API_KEY ? undefined : 'no_key');
  const { getToken } = useAuth();
  const tokenRef = useRef(getToken);
  tokenRef.current = getToken;
  const [state, setState] = useState<DataState>('loading');
  /** set once no market source answers: 'saved' = last real snapshot on screen, 'demo' = labelled deterministic data (lib/offlineDemo.ts) */
  const [offline, setOffline] = useState<OfflineInfo | null>(null);
  const offlineRef = useRef<OfflineInfo | null>(null);
  offlineRef.current = offline;
  const demoHist = useRef(new Set<string>());
  /** presenter's Live ⇄ Demo switch (Navbar pill / OfflineBanner): true = anchored demo data only, no live ingestion */
  const [demo, setDemoState] = useState(false);
  const demoRef = useRef(false);
  const autoRef = useRef(false); // set while no source answers (offline / empty feed) → saved snapshot or demo
  const failuresRef = useRef(0);
  const savedAtRef = useRef(0);
  const cycleRef = useRef<null | (() => Promise<void>)>(null);
  const anchorsRef = useRef<Anchors | null>(null);
  const getAnchors = useCallback((): Anchors => (anchorsRef.current ??= loadAnchors()), []);
  const feedRef = useRef<DirectSmartApiStream | null>(null);
  const listingsRef = useRef(new Map<string, Listing>());
  const selRef = useRef(selected);
  selRef.current = selected;
  const watchRef = useRef(watch);
  watchRef.current = watch;
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const seedRef = useRef<string[]>([]);
  seedRef.current = useMemo(() => universe.filter((i) => i.sector && i.sector !== 'Others').map((i) => i.symbol).slice(0, 300), [universe]);

  /** derive the banner state from the three causes (manual switch · no source answering · off-market gaps) — never flip-flops */
  const syncOffline = useCallback(() => {
    if (!savedAtRef.current || engine.fallback.size === 0) {
      const at = engine.fallback.size === 0 ? engine.snapshotAt || engine.lastQuotesAt : 0;
      if (at) savedAtRef.current = at;
    }
    const realN = engine.quotes.size - [...engine.fallback].filter((s) => !s.startsWith('idx:')).length;
    let next: OfflineInfo | null = null;
    if (demoRef.current) next = { kind: 'demo', at: 0, reason: 'manual' };
    else if (autoRef.current) next = realN > 0 && savedAtRef.current ? { kind: 'saved', at: savedAtRef.current, reason: 'offline' } : { kind: 'demo', at: 0, reason: 'offline' };
    else if (engine.fallback.size > 0 && !isMarketOpen(Date.now())) next = realN > 0 ? { kind: 'saved', at: savedAtRef.current || Date.now(), reason: 'gaps' } : { kind: 'demo', at: 0, reason: 'gaps' };
    setOffline((p) => (p?.kind === next?.kind && p?.reason === next?.reason && (p?.at ?? 0) === (next?.at ?? 0) ? p : next));
  }, [engine]);

  /** anchored demo rows for `syms` (+ indices) — cached real price first, late-Nov-2026 baseline otherwise (lib/priceAnchors.ts) */
  const demoFor = useCallback(
    (syms: string[], now: number) =>
      demoRows(
        uniq(syms).filter((s) => s && !INDEX_IDS.includes(s)).map((symbol) => ({ symbol, sector: engine.master.get(symbol)?.sector ?? '' })),
        now,
        true,
        getAnchors(),
      ),
    [engine, getAnchors],
  );

  /** drop demo candles of symbols that now carry real quotes, so real bars are fetched */
  const forgetStaleDemoBars = useCallback(() => {
    const stale = [...demoHist.current].filter((k) => !engine.fallback.has(k.split('|')[0]));
    if (!stale.length) return;
    engine.forgetHistory(stale);
    stale.forEach((k) => demoHist.current.delete(k));
  }, [engine]);

  const setDemo = useCallback(
    (on: boolean) => {
      if (on === demoRef.current) return;
      const now = Date.now();
      demoRef.current = on;
      setDemoState(on);
      try { sessionStorage.setItem(DEMO_KEY, on ? '1' : '0'); } catch { /* private window */ }
      if (on) {
        // remember the real prices on screen first: they become the anchors of the demo data
        const rows = engine.snapshotRows();
        if (rows.length) {
          // in-memory merge now (the demo rows need it); the localStorage write is deferred so the Demo click paints immediately
          anchorsRef.current = mergeAnchors(getAnchors(), rows, now);
          scheduleAnchorSave(anchorsRef.current);
        }
        engine.clearHistory();
        demoHist.current.clear();
        const want = uniq([selRef.current, ...focusRef.current, ...watchRef.current, ...engine.wantedQuotes(), ...seedRef.current, ...engine.quotes.keys()]);
        engine.forceFallback(demoFor(want, now), lastSessionClose(now));
        setState('ok');
      } else {
        engine.dropFallback();
        engine.clearHistory();
        demoHist.current.clear();
        autoRef.current = false;
        failuresRef.current = 0;
        void cycleRef.current?.();
      }
      syncOffline();
      bump();
    },
    [engine, demoFor, getAnchors, syncOffline],
  );
  const setDemoRef = useRef(setDemo);
  setDemoRef.current = setDemo;
  // layout effect: a remembered Demo session is applied BEFORE first paint, so the index cards never flash "loading"
  useIsoLayoutEffect(() => {
    try { if (sessionStorage.getItem(DEMO_KEY) === '1') setDemoRef.current(true); } catch { /* ignore */ }
  }, []);

  /* ── simulated tick stream: ONLY while Demo mode / the all-demo fallback is on; the interval is cleared the moment it ends ── */
  const demoStream = offline?.kind === 'demo';
  useEffect(() => {
    if (!demoStream) return;
    let seq = 0;
    const id = setInterval(() => {
      const now = Date.now();
      const ts = lastSessionClose(now) - 30_000; // inside the last demo bar: the active candle moves, no phantom weekend bar is created
      const A = getAnchors();
      seq++;
      for (const key of [...engine.fallback]) {
        if (key.startsWith('idx:')) {
          const ix = engine.indices.find((i) => i.id === key.slice(4));
          if (ix) engine.demoIndexTick(ix.id, demoStep(ix.id, ix.value, anchorPrice(ix.id, A), seq, 0.9, true), ts);
        } else {
          const q = engine.quotes.get(key);
          if (q) engine.demoTick(key, demoStep(key, q.ltp, anchorPrice(key, A, engine.master.get(key)?.sector ?? ''), seq), ts);
        }
      }
      bump(); // simulated prices never come through the (market-closed-frozen) tick pump
    }, DEMO_TICK_MS);
    return () => clearInterval(id);
  }, [engine, demoStream, getAnchors]);

  const watchKey = watch.join(',');
  const focusKey = focus.join(',');
  useEffect(() => {
    engine.want([...focus, ...watch]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, watchKey, focusKey]);

  /* ── Yahoo quotes ── */
  const fetchQuotes = useCallback(
    async (syms: string[]): Promise<boolean> => {
      const list = uniq(syms).filter(Boolean);
      let ok = false;
      for (let i = 0; i < list.length; i += CHUNK) {
        const part = list.slice(i, i + CHUNK).map((s) => (INDEX_IDS.includes(s) ? s : `${s}:${engine.master.get(s)?.exch ?? 'NSE'}`));
        try {
          const res = await fetch(`/api/quotes?s=${encodeURIComponent(part.join(','))}`, { cache: 'no-store', signal: AbortSignal.timeout(engine.ready ? 12000 : 5000) });
          if (!res.ok) continue;
          const j = (await res.json()) as { ok: boolean; rows?: YahooRow[] };
          if (j.ok && j.rows?.length) {
            engine.ingestRows(j.rows);
            ok = true;
          }
        } catch {
          /* network / timeout — the next cycle retries */
        }
      }
      return ok;
    },
    [engine],
  );

  useEffect(() => {
    let alive = true;
    let lastSeed = 0;
    let lastSave = 0;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const priority = () => uniq([selRef.current, ...focusRef.current, ...watchRef.current, ...engine.wantedQuotes(), ...INDEX_IDS]);

    /** off-market gap fill: wanted symbols / indices Yahoo did not return get anchored demo data (replaced by the first real batch) */
    const fillGaps = (syms: string[]) => {
      const now = Date.now();
      if (isMarketOpen(now)) return;
      const miss = syms.filter((s) => !INDEX_IDS.includes(s) && !engine.quotes.has(s));
      const idxMiss = INDEX_IDS.some((id) => !engine.indices.find((i) => i.id === id)?.loaded);
      if (!miss.length && !idxMiss) return;
      engine.ingestFallback(demoFor(miss, now), lastSessionClose(now));
    };

    const cycle = async () => {
      if (!alive) return;
      if (demoRef.current) {
        // presenter's Demo switch: no live ingestion at all
        bump();
        return void timers.push(setTimeout(cycle, 5000));
      }
      if (typeof document !== 'undefined' && document.hidden && engine.ready) return void timers.push(setTimeout(cycle, 5000));
      if (!engine.fallback.size && (engine.snapshotAt || engine.lastQuotesAt)) savedAtRef.current = engine.snapshotAt || engine.lastQuotesAt;
      const wantNow = priority();
      const ok = await fetchQuotes(wantNow);
      if (!alive || demoRef.current) return;
      if (ok) {
        failuresRef.current = 0;
        autoRef.current = false;
        setState('ok');
        fillGaps(wantNow); // weekend / after hours: anything Yahoo left out is filled with anchored demo data
        forgetStaleDemoBars();
        if (Date.now() - lastSave > 60_000) {
          lastSave = Date.now();
          const rows = engine.snapshotRows();
          saveSnapshot(rows);
          if (rows.length) { anchorsRef.current = mergeAnchors(getAnchors(), rows, lastSave); scheduleAnchorSave(anchorsRef.current); } // every real quote / close becomes a price anchor (debounced write)
        }
        if (Date.now() - lastSeed > 60_000) {
          lastSeed = Date.now();
          void fetchQuotes(seedRef.current).then(() => {
            if (!alive || demoRef.current) return;
            fillGaps(seedRef.current);
            forgetStaleDemoBars();
            syncOffline();
            bump();
          });
        }
      } else {
        // browser offline → immediately; empty / failed feed → after 1 miss off-market (weekend, evening) or 2 misses while the market is open
        failuresRef.current++;
        const offNet = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (offNet || failuresRef.current >= (isMarketOpen(Date.now()) ? 2 : 1)) {
          const now = Date.now();
          engine.ingestFallback(demoFor([...wantNow, ...seedRef.current], now), lastSessionClose(now));
          if (!autoRef.current) {
            autoRef.current = true;
            engine.resetEmptyHistory();
          }
          setState('ok');
        }
      }
      syncOffline();
      bump();
      const open = isMarketOpen(Date.now());
      const wait = !ok ? Math.min(30_000, 3000 * 2 ** Math.min(failuresRef.current, 3)) : open ? 10_000 : 60_000;
      timers.push(setTimeout(cycle, wait));
    };
    cycleRef.current = cycle;
    void cycle();
    const onVis = () => !document.hidden && void cycle();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      cycleRef.current = null;
      timers.forEach(clearTimeout);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [engine, fetchQuotes, demoFor, getAnchors, syncOffline, forgetStaleDemoBars]);

  const loadRef = useRef<null | (() => Promise<void>)>(null);
  // selecting a stock (or editing the focus basket) fetches its bars NOW instead of waiting up to 2.5 s for the next poll
  useEffect(() => {
    const id = setTimeout(() => void loadRef.current?.(), 60);
    return () => clearTimeout(id);
  }, [selected, focusKey]);

  /* ── Yahoo bars (history the UI asked for: 1-minute tape of the selected / focus symbols, daily closes for analytics, index sparklines) ── */
  useEffect(() => {
    let alive = true;
    let busy = false;
    const load = async () => {
      if (busy || !alive || !engine.ready) return;
      busy = true;
      try {
        engine.historyOf(selRef.current, '1m');
        focusRef.current.forEach((s) => engine.historyOf(s, '1m'));
        INDEX_IDS.forEach((id) => engine.historyOf(id, '5m'));
        const now = Date.now();
        const open = isMarketOpen(now);
        // intraday bars refresh every minute while the market is open; everything else is stable for 10 minutes
        const age = (tf: Timeframe) => ((tf === '1m' || tf === '5m') && open ? 60_000 : 10 * 60_000);
        const due = engine.pendingHistory(now, 0).filter((x) => engine.pendingHistory(now, age(x.tf)).some((y) => y.symbol === x.symbol && y.tf === x.tf)).slice(0, 4);
        await Promise.all(
          due.map(async ({ symbol, tf }) => {
            let bars: Candle[] = [];
            try {
              const r = await fetch(`/api/bars/${encodeURIComponent(symbol)}?tf=${tf}&exch=${engine.master.get(symbol)?.exch ?? 'NSE'}`, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
              if (r.ok) bars = ((await r.json()) as { bars?: Candle[] }).bars ?? [];
            } catch {
              /* leave empty — retried after the max age */
            }
            const q = engine.quotes.get(symbol);
            const ix = engine.indices.find((i) => i.id === symbol);
            const isDemoSym = engine.fallback.has(symbol) || engine.fallback.has(`idx:${symbol}`);
            if (demoRef.current || isDemoSym) bars = []; // demo quotes never mix with real candles
            if (!bars.length && (offlineRef.current || isDemoSym || !isMarketOpen(Date.now()))) {
              // offline / weekend / empty feed: deterministic labelled candles anchored on the price on screen (lib/offlineDemo.ts)
              const ltp = q?.ltp ?? ix?.value ?? 0;
              if (ltp > 0) bars = demoBars(symbol, tf, ltp, q?.avgVolume || 1_000_000, Date.now());
              if (bars.length && (offlineRef.current || isDemoSym)) demoHist.current.add(`${symbol}|${tf}`);
            }
            if (alive) engine.ingestBars(symbol, tf, bars);
          }),
        );
      } finally {
        busy = false;
      }
    };
    loadRef.current = load;
    const id = setInterval(load, 2500);
    void load();
    return () => {
      loadRef.current = null;
      alive = false;
      clearInterval(id);
    };
  }, [engine]);

  /* ── SmartAPI, direct browser → exchange socket (optional; Yahoo keeps running underneath as the fallback) ── */
  const sampler = useRef(new TickSampler());
  const outbox = useRef<TickRow[]>([]);
  // every tick is applied to the engine immediately and the chart canvas gets it through engine.onTick with NO batching; the React DOM
  // (tickers, tables, cards) repaints on an animation frame at most every DOM_BATCH_MS (≈4×/s) so prices stay crisp without millisecond jitter
  const pump = useRef<ReturnType<typeof createFramePump> | null>(null);
  if (pump.current === null) pump.current = createFramePump(() => bump(), DOM_BATCH_MS);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { pump.current?.cancel(); if (settle.current) clearTimeout(settle.current); }, []);
  const applyTick = useCallback(
    (m: MarketTick) => {
      if (demoRef.current) return; // Demo switch: live ticks are ignored
      if (m.isIndex) engine.applyIndexTick(m.symbol, m.lastPrice, m.prevClose);
      else {
        engine.applyTick(toEngineTick(m));
        // log a throttled copy of the REAL tick (09:15–15:30 IST only) for off-market replay + the CSV export
        const row = sampler.current.offer({ symbol: m.symbol, lastPrice: m.lastPrice, volume: m.volume, high: m.high, low: m.low, timestamp: m.timestamp });
        if (row && outbox.current.length < 3000) outbox.current.push(row);
      }
      if (isFrozen(isMarketOpen(Date.now()), engine.demoActive)) {
        // market closed: no 4×/s repaints — one settle paint after the closing-price tick burst ends
        if (settle.current) clearTimeout(settle.current);
        settle.current = setTimeout(() => { settle.current = null; bump(); }, FREEZE_SETTLE_MS);
      } else pump.current?.request();
    },
    [engine],
  );

  /* ── tick persistence: flush the outbox to /api/market/ticks every 30 s (silently stops if the server has no store / rejects us) ── */
  useEffect(() => {
    let off = false;
    let busy = false;
    const flush = async () => {
      if (off || busy || !outbox.current.length) return;
      busy = true;
      const batch = outbox.current.splice(0, 500);
      try {
        const token = await tokenRef.current();
        const r = await fetch('/api/market/ticks', { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ rows: batch }), signal: AbortSignal.timeout(10_000) });
        if (r.status === 501 || r.status === 401) off = true; // no store configured / not allowed: stop trying
      } catch { /* dropped; the next window logs fresh ticks */ }
      finally { busy = false; }
    };
    const id = setInterval(flush, 30_000);
    return () => { clearInterval(id); void flush(); };
  }, []);

  /* ── off-market replay: persisted last-session ticks → real 1-minute bars → bounded deterministic wobble (never alerts) ── */
  useEffect(() => {
    let alive = true;
    let day = '';
    let storeOff = false;
    let loading = false;
    const players = new Map<string, { r: Replayer; at: number }>();
    const persisted = new Map<string, TickRow[]>();
    const make = (s: string) => {
      const q = engine.quotes.get(s);
      if (!q) return;
      const bars = engine.historyOf(s, '1m');
      const rp = buildReplay({ rows: persisted.get(s), bars, ltp: q.ltp, high: q.high, low: q.low });
      if (rp) players.set(s, { r: new Replayer(rp), at: Date.now() });
    };
    const load = async (syms: string[]) => {
      for (let i = 0; i < syms.length; i += 20) {
        const part = syms.slice(i, i + 20);
        if (!storeOff) {
          try {
            const token = await tokenRef.current();
            const r = await fetch(`/api/market/replay?s=${encodeURIComponent(part.join(','))}`, { cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(12_000) });
            if (r.status === 501 || r.status === 401) storeOff = true;
            const j = (await r.json().catch(() => ({}))) as { source?: string; ticks?: Record<string, Omit<TickRow, 'symbol'>[]> };
            if (j.source === 'none') storeOff = true;
            for (const [sym, rows] of Object.entries(j.ticks ?? {})) persisted.set(sym, rows.map((x) => ({ ...x, symbol: sym })));
          } catch { /* fall through to bars / envelope */ }
        }
        part.forEach((s) => make(s));
      }
    };
    const tick = async () => {
      const now = Date.now();
      const f = feedRef.current;
      // replay only when there is no real stream: market closed AND the socket is not delivering ticks
      // Off-market freeze: the closing prices stay strictly static — the bounded-wobble replay is disabled (it only ever ran while closed)
      if (isFrozen(isMarketOpen(now), engine.demoActive)) return;
      if (isMarketOpen(now) || engine.demoActive || (f?.status === 'open' && (f.ticks ?? 0) > 0) || !engine.ready) return;
      const today = tradingDateOf(now);
      if (day !== today) {
        day = today;
        players.clear();
        persisted.clear();
      }
      const want = uniq([selRef.current, ...focusRef.current, ...watchRef.current]).filter((s) => engine.quotes.has(s)).slice(0, 40);
      const need = want.filter((s) => !players.has(s));
      if (need.length && !loading) {
        loading = true;
        try { await load(need); } finally { loading = false; }
      }
      for (const s of want) {
        const p = players.get(s);
        if (!p) continue;
        // an envelope-only symbol is upgraded to real bars as soon as they have arrived
        if (p.r.replay.kind === 'envelope' && now - p.at > 15_000 && engine.historyOf(s, '1m').length >= 2) make(s);
        engine.setReplayPrice(s, (players.get(s) ?? p).r.next());
      }
    };
    const id = setInterval(() => alive && void tick(), 2000);
    return () => { alive = false; clearInterval(id); };
  }, [engine]);

  useEffect(() => {
    if (!API_KEY) return;
    let alive = true;
    let stream: DirectSmartApiStream | null = null;
    let starting = false;
    let refreshed = false;
    let cooldownUntil = 0;
    const down = (why: LiveReason, cool = true) => {
      stream?.close();
      stream = feedRef.current = null;
      setConn('closed');
      setLiveReason(why);
      if (cool) cooldownUntil = Date.now() + RETRY_COOLDOWN_MS;
    };
    const start = async (refresh = false) => {
      if (starting || stream) return;
      starting = true;
      setConn('connecting');
      try {
        const token = await tokenRef.current();
        const r = await fetch(`/api/smartapi/session${refresh ? '?refresh=1' : ''}`, { cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(15000) });
        const j = (await r.json().catch(() => ({}))) as { ok?: boolean; clientCode?: string; feedToken?: string; reason?: LiveReason };
        if (!alive) return;
        if (!r.ok || !j.ok || !j.clientCode || !j.feedToken) return down(j.reason ?? (r.status === 401 ? 'unauthorized' : 'unreachable'), j.reason !== 'rate_limited');
        const s = new DirectSmartApiStream({
          apiKey: API_KEY,
          clientCode: j.clientCode,
          feedToken: j.feedToken,
          onTick: applyTick,
          onStatus: (c) => alive && stream === s && setConn(c),
          onOpen: () => {
            setLiveReason(undefined);
            syncSubs();
          },
          onError: () => {
            // retries exhausted (or the server rejected the token): try ONE fresh session, then fall back to Yahoo
            const wasRefreshed = refreshed;
            s.close();
            if (stream === s) stream = feedRef.current = null;
            if (!alive) return;
            if (!wasRefreshed) {
              refreshed = true;
              void start(true);
            } else down('stream_failed');
          },
        });
        stream = feedRef.current = s;
        s.connect();
      } catch {
        if (alive) down('unreachable');
      } finally {
        starting = false;
      }
    };
    const gate = () => {
      const inWindow = isStreamWindow(Date.now());
      if (!inWindow) {
        if (stream) down('outside_hours', false);
        else setLiveReason((r) => r ?? 'outside_hours');
        setConn((c) => (c === 'connecting' ? 'idle' : c));
        return;
      }
      if (!stream && !starting && Date.now() >= cooldownUntil) {
        refreshed = false;
        void start();
      }
    };
    gate();
    const id = setInterval(gate, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
      stream?.close();
      stream = feedRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, applyTick]);

  /** subscribe the symbols the UI needs (selected → focus basket → watchlist → top of the universe); tokens come from /api/smartapi/tokens */
  const subbing = useRef(false);
  const syncSubs = useCallback(async () => {
    const stream = feedRef.current;
    if (!stream || subbing.current) return;
    subbing.current = true;
    try {
      const want = uniq([selRef.current, ...focusRef.current, ...watchRef.current, ...seedRef.current.slice(0, 80)]).filter(Boolean);
      const missing = want.filter((s) => !listingsRef.current.has(s));
      for (let i = 0; i < missing.length; i += 100) {
        const part = missing.slice(i, i + 100);
        try {
          const r = await fetch(`/api/smartapi/tokens?s=${encodeURIComponent(part.join(','))}`, { signal: AbortSignal.timeout(30000) });
          const j = (await r.json()) as { ok?: boolean; listings?: Record<string, { token: string; exchangeType: number }> };
          for (const s of part) {
            const l = j.listings?.[s];
            // unknown symbols are remembered as "no token" so they are not re-requested every pass
            listingsRef.current.set(s, l ? { symbol: s, token: l.token, exchangeType: l.exchangeType } : { symbol: s, token: '', exchangeType: 0 });
          }
        } catch {
          break; // try again on the next change
        }
      }
      stream.subscribe(want.map((s) => listingsRef.current.get(s)).filter((l): l is Listing => !!l && !!l.token));
    } finally {
      subbing.current = false;
    }
  }, []);

  useEffect(() => {
    if (conn === 'open') void syncSubs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, selected, watchKey, focusKey, conn]);

  useEffect(() => {
    let i = 0;
    let lastMode: FeedMode | null = null;
    const evalMode = () => {
      const now = Date.now();
      const open = isMarketOpen(now);
      // an open socket alone doesn't make it live — real Angel One ticks must be flowing
      const streaming = feedRef.current?.status === 'open' && now - (feedRef.current?.lastTickAt ?? 0) < 45_000;
      const streamTicking = feedRef.current?.status === 'open' && (feedRef.current?.ticks ?? 0) > 0;
      const m: FeedMode = open && streaming ? 'live' : !open && streamTicking ? 'snapshot' : 'delayed';
      if (m !== lastMode) {
        lastMode = m;
        engine.setMode(m);
        setMode(m);
      }
    };
    evalMode();
    const id = setInterval(() => {
      if (i % 4 === 0) evalMode();
      engine.step(selRef.current, Date.now()); // housekeeping only (selection changes); prices never move here
      // market closed → nothing animates: skip the 2×/s repaint so the DOM stays completely still
      if (++i % 2 === 0 && !isFrozen(isMarketOpen(Date.now()), engine.demoActive)) pump.current?.request(); // same gate as ticks → ≤ 4 repaints/s in total
    }, 250);
    bump();
    return () => clearInterval(id);
  }, [engine]);

  const retry = useCallback(() => {
    if (demoRef.current) return setDemoRef.current(false); // "Back to Live feed"
    setState('loading');
    void fetchQuotes([selRef.current, ...INDEX_IDS]).then((ok) => {
      setState(ok || engine.ready ? 'ok' : 'error');
      if (ok) {
        autoRef.current = false;
        failuresRef.current = 0;
        forgetStaleDemoBars();
        syncOffline();
      }
    });
  }, [engine, fetchQuotes, forgetStaleDemoBars, syncOffline]);

  /** newest tick time on the browser socket (0 = none) — a getter so consumers can poll it without re-rendering the page */
  const getLastTickAt = useCallback(() => feedRef.current?.lastTickAt ?? 0, []);
  return { engine, version, mode, conn, liveReason, state, offline, retry, getLastTickAt, demo, setDemo };
}
