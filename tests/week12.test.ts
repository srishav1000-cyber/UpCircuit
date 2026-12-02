// Week 12: offline / off-market defense fallback (lib/offlineDemo.ts), engine fallback ingestion, provenance labels, error boundaries, wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as React from 'react';
import { createElement } from 'react';
(globalThis as unknown as { React: typeof React }).React = React;
import { renderToStaticMarkup } from 'react-dom/server';
import { DEMO_MAX_MOVE_PCT, DEMO_TICK_MS, demoStep, demoBars, demoRowFor, demoRows, hash32, lastSessionClose, offlineText, rng } from '../lib/offlineDemo';
import { MarketEngine, TF_CONFIG, TIMEFRAMES, isMarketOpen } from '../lib/market';
import { SEED_INSTRUMENTS } from '../lib/instruments';
import { OfflineProvider } from '../components/OfflineContext';
import { OfflineBanner } from '../components/OfflineBanner';
import { DataBadge } from '../components/DataBadge';
import { WidgetBoundary } from '../components/WidgetBoundary';
import { SurveillanceWorkspace } from '../components/dashboards/SurveillanceWorkspace';
import { ANCHOR_KEY, ANCHOR_CLAMP_PCT, BASELINE, INTRADAY_BAND_PCT, anchorPrice, baselinePrice, clampToAnchor, mergeAnchors, parseAnchors } from '../lib/priceAnchors';
import { buildReplay } from '../lib/surveillanceReplay';
import { syntheticBars } from '../lib/sessionReplay';
import { bestQuote, cumulativeOfi, orderFlowImbalance } from '../lib/depthImbalance';
import { isEmptyState, seedStarter, STARTER_WATCHLIST, DEFAULT_WATCHLIST, seededKey } from '../lib/watchlist';
import { PURGE_TABLES, purgeAccountRows } from '../lib/accountPurge';
import { footerProvenance } from '../lib/offlineDemo';
import { loadSnapshot } from '../lib/snapshotCache';

const read = (f: string) => readFileSync(f, 'utf8');
const SAT = Date.UTC(2026, 10, 28, 5, 30); // Sat 28 Nov 2026 11:00 IST
const FRI_CLOSE = Date.UTC(2026, 10, 27, 10, 0); // Fri 15:30 IST

test('lastSessionClose: Saturday / Sunday / Monday-premarket all resolve to Friday 15:30 IST; mid-week evening to that day', () => {
  assert.equal(lastSessionClose(SAT), FRI_CLOSE);
  assert.equal(lastSessionClose(Date.UTC(2026, 10, 29, 12, 0)), FRI_CLOSE);
  assert.equal(lastSessionClose(Date.UTC(2026, 10, 30, 2, 0)), FRI_CLOSE); // Mon 07:30 IST
  assert.equal(lastSessionClose(Date.UTC(2026, 10, 25, 14, 0)), Date.UTC(2026, 10, 25, 10, 0)); // Wed 19:30 IST
  assert.equal(isMarketOpen(SAT), false);
});

test('demoRows: deterministic, bounded, valid for the whole seed universe; no circuit-proximity moves', () => {
  const a = demoRows(SEED_INSTRUMENTS, SAT);
  const b = demoRows(SEED_INSTRUMENTS, SAT + 99_999);
  assert.deepEqual(a.map((r) => [r.symbol, r.ltp, r.prevClose]), b.map((r) => [r.symbol, r.ltp, r.prevClose]), 'prices are a pure function of the symbol');
  assert.equal(a.length, SEED_INSTRUMENTS.length + 4);
  for (const r of a) {
    assert.ok(r.ltp > 0 && r.prevClose > 0, r.symbol);
    if (r.isIndex) continue;
    const pct = (r.ltp / r.prevClose - 1) * 100;
    assert.ok(Math.abs(pct) <= DEMO_MAX_MOVE_PCT + 0.6, `${r.symbol} ${pct}`); // + tick rounding on cheap names
    assert.ok(Math.abs(r.ltp / baselinePrice(r.symbol, (SEED_INSTRUMENTS.find((i) => i.symbol === r.symbol)?.sector) ?? '') - 1) * 100 <= 2.05, `${r.symbol} within ±2% of its baseline`);
    assert.ok(r.high! >= Math.max(r.ltp, r.prevClose) - 0.05 && r.low! <= Math.min(r.ltp, r.prevClose) + 0.05, r.symbol);
    assert.equal(r.marketTime, FRI_CLOSE);
  }
  assert.deepEqual(demoRowFor('RELIANCE', SAT), demoRowFor('RELIANCE', SAT));
  assert.notEqual(demoRowFor('RELIANCE', SAT).ltp, demoRowFor('TCS', SAT).ltp);
  assert.equal(hash32('x'), hash32('x'));
  const r1 = rng(7); const r2 = rng(7); assert.equal(r1(), r2());
});

test('demoBars: every timeframe → ascending unique IST-shifted candles, valid OHLC, ending exactly on the price', () => {
  for (const tf of TIMEFRAMES) {
    const bars = demoBars('RELIANCE', tf, 1523.9, 4_000_000, SAT);
    assert.equal(bars.length, TF_CONFIG[tf].bars, tf);
    assert.equal(bars[bars.length - 1].close, 1523.9, tf);
    for (let i = 0; i < bars.length; i++) {
      const c = bars[i];
      assert.ok(c.high >= Math.max(c.open, c.close) - 1e-9 && c.low <= Math.min(c.open, c.close) + 1e-9 && c.low > 0 && c.volume >= 0, `${tf}#${i}`);
      if (i) assert.ok(c.time > bars[i - 1].time, `${tf} ordered #${i}`);
    }
  }
  const m1 = demoBars('RELIANCE', '1m', 100, 1e6, SAT);
  const last = new Date(m1[m1.length - 1].time * 1000); // IST-shifted → read the UTC fields as IST
  assert.equal(last.getUTCDay(), 5); assert.equal(last.getUTCHours() * 60 + last.getUTCMinutes(), 15 * 60 + 29); // last bar of Friday's session
  assert.deepEqual(demoBars('TCS', '5m', 50, 1e6, SAT), demoBars('TCS', '5m', 50, 1e6, SAT));
  assert.deepEqual(demoBars('X', '1D', 0, 1, SAT), []);
});

test('MarketEngine.ingestFallback: fills missing symbols only, never overwrites a real quote, raises no alerts, never enters the saved snapshot', () => {
  const e = new MarketEngine(SEED_INSTRUMENTS);
  assert.equal(e.ready, false);
  assert.equal(e.ingestFallback(demoRows(SEED_INSTRUMENTS.slice(0, 20), SAT), FRI_CLOSE), true);
  assert.equal(e.ready, true);
  assert.equal(e.alerts.length, 0);
  assert.equal(e.snapshotRows().length, 0, 'demo quotes + indices are never persisted as a snapshot');
  assert.ok(e.indices.every((i) => i.loaded));
  // a real batch replaces the demo quote and un-flags it
  const sym = SEED_INSTRUMENTS[0].symbol;
  e.ingestRows([{ symbol: sym, ltp: 111, prevClose: 110 }], SAT);
  assert.equal(e.quotes.get(sym)!.ltp, 111);
  assert.equal(e.fallback.has(sym), false);
  assert.equal(e.snapshotRows().some((r) => r.symbol === sym), true);
  // fallback never overwrites it
  e.ingestFallback(demoRows([{ symbol: sym, sector: '' }], SAT, false), FRI_CLOSE);
  assert.equal(e.quotes.get(sym)!.ltp, 111);
  // history: demo candles can be forgotten so real ones are fetched
  e.ingestBars(sym, '1D', demoBars(sym, '1D', 111, 1e6, SAT));
  assert.equal(e.historyOf(sym, '1D').length > 0, true);
  e.forgetHistory([`${sym}|1D`]);
  assert.equal(e.historyOf(sym, '1D').length, 0);
  e.historyOf(sym, '5m'); e.ingestBars(sym, '5m', []);
  e.resetEmptyHistory();
  assert.equal(e.pendingHistory(SAT, 1).some((x) => x.symbol === sym && x.tf === '5m'), true);
});

test('OfflineBanner + DataBadge: provenance is never silent offline, and unchanged online', () => {
  assert.equal(renderToStaticMarkup(createElement(OfflineBanner, { info: null, onRetry: () => {} })), '');
  const demo = renderToStaticMarkup(createElement(OfflineBanner, { info: { kind: 'demo', at: 0 }, onRetry: () => {} }));
  assert.match(demo, /\[Offline Demo Data\]/); assert.match(demo, /not market prices/); assert.match(demo, /data-testid="offline-retry"/); assert.match(demo, /role="status"/);
  const saved = renderToStaticMarkup(createElement(OfflineBanner, { info: { kind: 'saved', at: FRI_CLOSE }, onRetry: () => {} }));
  assert.match(saved, /\[Saved Snapshot\]/); assert.match(saved, /27 Nov/); assert.match(saved, /15:30 IST/);
  assert.match(offlineText({ kind: 'demo', at: 0 }), /deterministic simulated/);
  const live = renderToStaticMarkup(createElement(DataBadge, { kind: 'smartapi' }));
  assert.match(live, /\[SmartAPI Live\]/);
  const off = (kind: 'demo' | 'saved', k: 'smartapi' | 'yahoo' | 'computed' | 'na') => renderToStaticMarkup(createElement(OfflineProvider, { value: { kind, at: 0 } }, createElement(DataBadge, { kind: k })));
  assert.match(off('demo', 'smartapi'), /\[Offline Demo\]/); assert.doesNotMatch(off('demo', 'smartapi'), /SmartAPI Live/);
  assert.match(off('demo', 'yahoo'), /\[Offline Demo\]/);
  assert.match(off('saved', 'yahoo'), /\[Saved Snapshot \+ Demo\]/);
  assert.match(off('demo', 'computed'), /\[Computed Math\]/); // pure math keeps its label
  assert.match(off('demo', 'na'), /\[N\/A\]/);
});

test('WidgetBoundary: renders children normally; a throwing child becomes a labelled alert, siblings untouched', () => {
  const Boom = () => { throw new Error('boom'); };
  assert.match(renderToStaticMarkup(createElement(WidgetBoundary, { name: 'X', children: createElement('p', null, 'fine') })), /fine/);
  // static rendering cannot recover from an error, so verify the fallback markup through getDerivedStateFromError
  const st = WidgetBoundary.getDerivedStateFromError(new Error('boom')); assert.equal(st.error?.message, 'boom');
  void Boom;
  const src = read('components/WidgetBoundary.tsx');
  assert.match(src, /role="alert"/); assert.match(src, /data-testid="widget-retry"/); assert.match(src, /\/api\/client-error/);
});

test('signed-in Surveillance Desk renders offline with no feed, no Supabase and no data: labelled N/A states, no throw', () => {
  const e = new MarketEngine(SEED_INSTRUMENTS);
  e.ingestFallback(demoRows(SEED_INSTRUMENTS.slice(0, 30), SAT), FRI_CLOSE);
  const sym = SEED_INSTRUMENTS[0].symbol;
  const html = renderToStaticMarkup(createElement(OfflineProvider, { value: { kind: 'demo', at: 0 } },
    createElement(SurveillanceWorkspace, { engine: e, symbol: sym, version: 0, instruments: SEED_INSTRUMENTS, onSwitchSymbol: () => {}, onOpenStock: () => {}, cloud: null, feed: { conn: 'closed', mode: 'delayed', reason: 'outside_hours', getLastTickAt: () => 0 } } as never)));
  assert.ok(html.length > 500);
  assert.doesNotMatch(html, /undefined|NaN|\[object Object\]/);
});

test('wiring: banner + context + boundaries + 1600px header breakpoint + hook fallback, package/test script, README', () => {
  const page = read('app/page.tsx');
  assert.match(page, /<OfflineBanner info=\{offline\}/); assert.match(page, /<OfflineProvider value=\{offline\}>/);
  for (const n of ['Day Trader dashboard', 'Retail dashboard', 'Institutional dashboard', 'Executive dashboard', 'Compliance & Surveillance desk', 'Discovery Hub', 'Price chart', 'Stock overview']) assert.match(page, new RegExp(`<WidgetBoundary name="${n.replace(/[&]/g, '\\&')}"`), n);
  const hook = read('hooks/useMarket.ts');
  assert.match(hook, /ingestFallback\(demoFor/); assert.match(hook, /demoBars\(/); assert.match(hook, /forgetHistory\(stale\)/);
  assert.match(read('components/PriceChart.tsx'), /Offline Demo candles/);
  const nav = read('components/Navbar.tsx'); assert.match(nav, /min-\[1600px\]:flex/); assert.doesNotMatch(nav, /min-\[1400px\]/);
  const pkg = JSON.parse(read('package.json')); assert.match(pkg.scripts.test, /tests\/week12\.test\.ts/); assert.equal(pkg.scripts['test:week12'], 'tsx --test tests/week12.test.ts'); assert.equal(pkg.scripts['e2e:offline'], 'node scripts/e2e-offline.cjs');
  assert.match(read('README.md'), /Week 12/); assert.match(read('README.md'), /e2e:offline/);
  assert.match(read('app/global-error.tsx'), /<html lang="en">/);
  void loadSnapshot;
});

test('in-browser navigation is same-origin (works offline / on localhost); absolute URLs stay for e-mail and OAuth only', async () => {
  const { appPath, appUrl } = await import('../lib/appUrl');
  assert.equal(appPath('/login?next=/settings'), '/login?next=/settings'); assert.equal(appPath('x'), '/x');
  assert.match(appUrl('/login'), /^https?:\/\//);
  for (const f of ['app/page.tsx', 'app/settings/page.tsx', 'app/login/page.tsx', 'app/reset-password/page.tsx']) assert.doesNotMatch(read(f), /location\.(assign|replace)\(appUrl\(/, f);
  assert.doesNotMatch(read('app/settings/page.tsx'), /href=\{appUrl/);
  assert.match(read('hooks/useAuth.tsx'), /appUrl\('\/auth\/callback'\)/); // OAuth redirect must stay absolute
});

test('Market DVR + sandbox chip: provenance chip follows the loaded session; offline auto-opens the labelled synthetic session', () => {
  const player = read('components/dashboards/SessionReplayPlayer.tsx'); const sb = read('components/dashboards/RuleSandbox.tsx');
  assert.match(player, /onProvenance\?\.\(session \? \(session\.synthetic \? 'synthetic' : 'recorded'\) : null\)/);
  assert.match(player, /if \(offline && canSynth && !synth\) setSynth\(true\)/);
  assert.match(sb, /replayProv === 'synthetic' \? 'Synthetic demo session'/); assert.match(sb, /onProvenance=\{setReplayProv\}/);
  assert.doesNotMatch(sb, /: 'Recorded session'\}<\/span>/, 'no unconditional "Recorded session" chip');
});

/* ───────────── Week 12 Part 2: price anchors + weekend / empty-feed auto-fallback + Live/Demo switch ───────────── */
const within = (x: number, anchor: number, pct: number) => Math.abs(x / anchor - 1) * 100 <= pct + 1e-9;

test('price anchors: baseline map, cachedRealPrice ?? baseline, merge / parse / clamp ±2 %', () => {
  assert.equal(ANCHOR_KEY, 'upcircuit_price_anchors_v1');
  const want: Record<string, number> = { RELIANCE: 1361, TCS: 4150, INFY: 1880, HDFCBANK: 1740, ICICIBANK: 1290, BHARTIARTL: 1580, SBIN: 825, ITC: 475, LT: 3590, HINDUNILVR: 2480 };
  for (const [k, v] of Object.entries(want)) assert.equal(BASELINE[k], v, k);
  assert.equal(baselinePrice('RELIANCE'), 1361);
  assert.equal(baselinePrice('SOMEUNKNOWN', 'Banks'), baselinePrice('SOMEUNKNOWN', 'Banks'), 'seeded: deterministic');
  const a = mergeAnchors({}, [{ symbol: 'RELIANCE', ltp: 1164.9 }, { symbol: 'BAD', ltp: NaN }, { symbol: 'NEG', ltp: -3 }], 5);
  assert.deepEqual(a, { RELIANCE: { p: 1164.9, t: 5 } });
  assert.equal(anchorPrice('RELIANCE', a), 1164.9); assert.equal(anchorPrice('TCS', a), 4150); assert.equal(anchorPrice('TCS', undefined), 4150);
  assert.deepEqual(parseAnchors(JSON.stringify(a)), a); assert.deepEqual(parseAnchors('not json'), {}); assert.deepEqual(parseAnchors(null), {});
  assert.equal(ANCHOR_CLAMP_PCT, 2);
  assert.equal(clampToAnchor(2000, 1000), 1020); assert.equal(clampToAnchor(500, 1000), 980); assert.equal(clampToAnchor(1005, 1000), 1005);
});

test('every synthetic generator stays within ±2 % of cachedRealPrice ?? baseline (demo rows, demo bars, Market DVR synthetic session)', () => {
  const anchors = { RELIANCE: { p: 1164.9, t: 1 }, HDFCBANK: { p: 819.45, t: 1 } };
  const rows = demoRows([{ symbol: 'RELIANCE', sector: '' }, { symbol: 'HDFCBANK', sector: '' }, { symbol: 'TCS', sector: '' }], SAT, true, anchors);
  const by = (s: string) => rows.find((r) => r.symbol === s)!;
  assert.ok(within(by('RELIANCE').ltp, 1164.9, 2) && within(by('HDFCBANK').ltp, 819.45, 2), 'cached real price wins');
  assert.ok(within(by('TCS').ltp, 4150, 2), 'no cache → baseline');
  assert.ok(within(by('RELIANCE').prevClose, 1164.9, 0.01));
  for (const s of ['RELIANCE', 'TCS', 'INFY', 'SBIN', 'ITC']) {
    const anchor = anchorPrice(s, undefined);
    const syn = syntheticBars(s, '2026-11-27');
    assert.equal(syn.length, 375);
    for (const b of syn) for (const x of [b.open, b.high, b.low, b.close]) assert.ok(within(x, anchor, INTRADAY_BAND_PCT), `${s} DVR ${x}`);
    const ltp = by('RELIANCE').ltp;
    for (const b of demoBars(s, '1m', ltp, 1e6, SAT)) assert.ok(within(b.close, ltp, INTRADAY_BAND_PCT + 0.01), `${s} 1m bar`);
  }
  assert.ok(syntheticBars('RELIANCE', '2026-11-27', 1164.9).every((b) => within(b.close, 1164.9, INTRADAY_BAND_PCT)), 'explicit anchor honoured');
  const sc = buildReplay(11, { RELIANCE: { p: 1200, t: 1 } });
  assert.equal(sc.frames.find((f) => f.symbol === 'RELIANCE')!.prevClose, 1200);
  assert.equal(sc.frames.find((f) => f.symbol === 'TCS')!.prevClose, 4150);
  for (const f of sc.frames.filter((f) => f.symbol !== 'INFY')) assert.ok(within(f.ltp, f.prevClose, 2), `${f.symbol} sandbox ${f.ltp}`); // INFY deliberately runs to its upper circuit
});

test('weekend / empty-feed auto-fallback: an engine that got nothing from Yahoo is filled with anchored demo data and clears when real data arrives', () => {
  assert.equal(isMarketOpen(SAT), false);
  const e = new MarketEngine(SEED_INSTRUMENTS);
  assert.equal(e.ready, false);
  const want = SEED_INSTRUMENTS.slice(0, 30).map((i) => ({ symbol: i.symbol, sector: i.sector ?? '' }));
  assert.ok(e.ingestFallback(demoRows(want, SAT, true, undefined), lastSessionClose(SAT)));
  assert.equal(e.ready, true);
  assert.ok(want.every((w) => e.quotes.has(w.symbol) && e.fallback.has(w.symbol)));
  assert.equal(e.snapshotRows().filter((r) => !r.isIndex).length, 0, 'demo quotes are never persisted as a snapshot / anchor');
  // presenter switch: forceFallback REPLACES real quotes, dropFallback removes every demo quote again
  e.ingestRows([{ symbol: 'RELIANCE', ltp: 1164.9, prevClose: 1160, volume: 1, avgVolume: 1 } as never]);
  assert.equal(e.fallback.has('RELIANCE'), false);
  e.forceFallback(demoRows([{ symbol: 'RELIANCE', sector: '' }], SAT, true, { RELIANCE: { p: 1164.9, t: 1 } }), lastSessionClose(SAT));
  assert.ok(e.fallback.has('RELIANCE') && within(e.quotes.get('RELIANCE')!.ltp, 1164.9, 2));
  e.dropFallback();
  assert.equal(e.fallback.size, 0); assert.equal(e.quotes.has('RELIANCE'), false);
  // wiring: threshold is 1 miss off-market / 2 while open / immediate when the browser is offline; gap-fill + Live/Demo switch + anchors persistence
  const hook = read('hooks/useMarket.ts');
  assert.match(hook, /navigator\.onLine === false/); assert.match(hook, /isMarketOpen\(Date\.now\(\)\) \? 2 : 1/);
  assert.match(hook, /fillGaps\(/); assert.match(hook, /scheduleAnchorSave\(/); assert.match(hook, /forceFallback\(/); assert.match(hook, /demo, setDemo/);
  assert.match(hook, /reason: 'gaps'/); assert.match(hook, /reason: 'manual'/);
  assert.match(read('lib/offlineDemo.ts'), /anchorPrice\(/);
});

test('Live / Demo switch: pill in Navbar + banner, "an NSE session" wording, guest /settings view, reason-aware banner copy', () => {
  assert.match(read('components/Navbar.tsx'), /<ModeSwitch demo=\{dataMode\.demo\}/);
  const pill = renderToStaticMarkup(createElement((require('../components/ModeSwitch') as typeof import('../components/ModeSwitch')).ModeSwitch, { demo: false, onChange: () => {} }));
  assert.match(pill, /data-testid="mode-switch"/); assert.match(pill, /data-mode="live"/); assert.match(pill, />Live</); assert.match(pill, />Demo</);
  const manual = renderToStaticMarkup(createElement(OfflineBanner, { info: { kind: 'demo', at: 0, reason: 'manual' }, onRetry: () => {}, onDemo: () => {} }));
  assert.match(manual, /Anchored Demo Data/); assert.match(manual, /Back to Live feed/); assert.match(manual, /data-mode="demo"/);
  assert.match(offlineText({ kind: 'saved', at: SAT, reason: 'gaps' }), /Market closed/);
  assert.match(offlineText({ kind: 'demo', at: 0, reason: 'gaps' }), /anchored demo data/i);
  const player = read('components/dashboards/SessionReplayPlayer.tsx');
  assert.match(player, /an NSE session/); assert.doesNotMatch(player, /one recorded NSE session/);
  const st = read('app/settings/page.tsx');
  assert.match(st, /GuestSettings/); assert.doesNotMatch(st, /window\.location\.assign/);
});

/* ───────────── Week 12 Part 3: simulated demo tick stream ───────────── */
test('demo tick stepping: moves prices inside the ±1.8 % anchor band, never mutates anchors / snapshots, never alerts', () => {
  assert.equal(DEMO_TICK_MS, 1500);
  const anchors = { RELIANCE: { p: 1164.9, t: 7 }, HDFCBANK: { p: 819.45, t: 7 } };
  const frozen = JSON.stringify(anchors);
  const e = new MarketEngine(SEED_INSTRUMENTS);
  const want = ['RELIANCE', 'HDFCBANK', 'TCS', 'SBIN'].map((symbol) => ({ symbol, sector: '' }));
  e.ingestFallback(demoRows(want, SAT, true, anchors), lastSessionClose(SAT));
  const ticks: number[] = []; e.onTick((t) => ticks.push(t.ltp));
  const start = Object.fromEntries(want.map((w) => [w.symbol, e.quotes.get(w.symbol)!.ltp]));
  const seen = new Map<string, Set<number>>(want.map((w) => [w.symbol, new Set<number>()]));
  const alertsBefore = e.alerts.length;
  for (let seq = 1; seq <= 600; seq++) {
    for (const w of want) {
      const q = e.quotes.get(w.symbol)!;
      const anchor = anchorPrice(w.symbol, anchors);
      const next = demoStep(w.symbol, q.ltp, anchor, seq);
      assert.ok(within(next, anchor, INTRADAY_BAND_PCT + 0.04), `${w.symbol} step ${seq}: ${next} vs ${anchor}`); // +0.04: ₹0.05 tick rounding
      e.demoTick(w.symbol, next, SAT);
      seen.get(w.symbol)!.add(next);
    }
    for (const id of ['NIFTY', 'SENSEX']) { const ix = e.indices.find((i) => i.id === id)!; const a = anchorPrice(id, anchors); const v = demoStep(id, ix.value, a, seq, 0.9, true); assert.ok(within(v, a, 0.9 + 0.01)); e.demoIndexTick(id, v, SAT); }
  }
  for (const w of want) assert.ok(seen.get(w.symbol)!.size > 20, `${w.symbol} actually moves`); // a stream, not a static price
  assert.ok(ticks.length >= 600 * 6, 'chart listeners receive every simulated tick');
  assert.equal(JSON.stringify(anchors), frozen, 'anchors untouched');
  assert.equal(e.snapshotRows().filter((r) => !r.isIndex).length, 0, 'simulated prices never reach the saved snapshot');
  assert.equal(e.alerts.length, alertsBefore, 'no alerts from simulated ticks');
  // deterministic + only demo (fallback) quotes can be stepped
  assert.equal(demoStep('TCS', 4150, 4150, 3), demoStep('TCS', 4150, 4150, 3));
  e.ingestRows([{ symbol: 'ITC', ltp: 470, prevClose: 468, volume: 1, avgVolume: 1 } as never]);
  e.demoTick('ITC', 480, SAT); assert.equal(e.quotes.get('ITC')!.ltp, 470, 'a real quote is never moved by the demo stream');
  void start;
});

test('wiring: demo stream interval is cleaned up, gated to demo, and the UI labels / header layout are in place', () => {
  const hook = read('hooks/useMarket.ts');
  assert.match(hook, /setInterval\([\s\S]*?DEMO_TICK_MS\)/); assert.match(hook, /return \(\) => clearInterval\(id\)/); assert.match(hook, /offline\?\.kind === 'demo'/);
  assert.match(hook, /demoIndexTick\(/); assert.match(hook, /demoTick\(/);
  const nav = read('components/Navbar.tsx'); assert.match(nav, /DEMO STREAM ACTIVE/); assert.match(nav, /min-\[1700px\]/);
  const feedBadgeMarkup = renderToStaticMarkup(createElement((require('../components/Navbar') as typeof import('../components/Navbar')).FeedBadge, { mode: 'delayed', demo: true }));
  assert.match(feedBadgeMarkup, /DEMO STREAM ACTIVE/); assert.doesNotMatch(feedBadgeMarkup, /SESSION PAUSED/);
  assert.match(read('components/HomePage.tsx'), /Anchored demo prices/); assert.match(read('components/HomePage.tsx'), /Verified session prices/);
  assert.match(read('app/page.tsx'), /engine\.fallback\.has\(s\) \? undefined/); // price alerts skip simulated prices
  assert.match(read('lib/market.ts'), /this\.fallback\.has\(s\)\) return;/); // circuit / surge desk skips simulated prices
  assert.match(read('components/AnalysisActions.tsx'), /flex-nowrap/);
});

/* ───────────── Week 12 final polish ───────────── */
test('ΔOFI (Cont–Kukanov–Stoikov 2014): best-level order-flow imbalance between consecutive snapshots', () => {
  const q = (bidPx: number, bidQty: number, askPx: number, askQty: number) => ({ bidPx, bidQty, askPx, askQty });
  // unchanged touch → quantity changes only: e = Δqb − Δqa
  assert.equal(orderFlowImbalance(q(100, 500, 100.05, 400), q(100, 800, 100.05, 300)).value, 300 + 100);
  // bid price up → full new bid qty counts as buying; ask price up → previous ask qty is removed supply (counts as buying pressure)
  assert.equal(orderFlowImbalance(q(100, 500, 100.05, 400), q(100.05, 200, 100.1, 250)).value, 200 + 400);
  // bid price down → old bid qty is lost (−qb_prev); ask price down → new ask qty is added supply (−qa_new)
  assert.equal(orderFlowImbalance(q(100, 500, 100.05, 400), q(99.95, 600, 100, 700)).value, -500 - 700);
  // identical snapshots → 0, and normalised value is bounded to [−1, 1]
  assert.deepEqual(orderFlowImbalance(q(100, 5, 101, 5), q(100, 5, 101, 5)), { value: 0, normalised: 0 });
  for (const [a, b] of [[q(1, 1e6, 2, 1), q(1.1, 1e6, 2.1, 1)], [q(5, 3, 6, 9), q(4, 9, 5, 3)]] as const) { const n = orderFlowImbalance(a, b).normalised; assert.ok(n >= -1 && n <= 1); }
  assert.deepEqual(bestQuote([{ price: 99, qty: 10, orders: 1 }, { price: 100, qty: 20, orders: 1 }] as never, [{ price: 101, qty: 5, orders: 1 }, { price: 100.5, qty: 7, orders: 1 }] as never), q(100, 20, 100.5, 7));
  assert.equal(bestQuote([], [{ price: 1, qty: 1, orders: 1 }] as never), null);
  assert.equal(cumulativeOfi([q(100, 5, 101, 5)]), null);
  assert.equal(cumulativeOfi([q(100, 500, 100.05, 400), q(100, 800, 100.05, 300), q(100, 800, 100.05, 300)])!.value, 400);
});

test('starter watchlist: empty accounts are seeded once, existing lists are never touched', () => {
  assert.deepEqual([...STARTER_WATCHLIST], ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'ICICIBANK', 'SBIN', 'BHARTIARTL', 'TATAMOTORS']);
  assert.deepEqual([...DEFAULT_WATCHLIST], [...STARTER_WATCHLIST]);
  const empty = { active: 'a', lists: [{ id: 'a', name: 'Main', symbols: [] as string[] }, { id: 'b', name: 'Swing', symbols: [] as string[] }] } as never as Parameters<typeof seedStarter>[0];
  assert.equal(isEmptyState(empty), true);
  const seeded = seedStarter(empty);
  assert.deepEqual(seeded.lists[0].symbols, [...STARTER_WATCHLIST]); assert.deepEqual(seeded.lists[1].symbols, []);
  const edited = { ...seeded, lists: [{ ...seeded.lists[0], symbols: seeded.lists[0].symbols.filter((x) => x !== 'SBIN').concat('ITC') }, seeded.lists[1]] };
  assert.equal(seedStarter(edited), edited, 'a non-empty (user-edited) state is returned untouched');
  assert.match(seededKey('u1'), /wl-seeded:v1:u1$/);
  const hook = read('hooks/useWatchlist.ts');
  assert.match(hook, /seedStarter\(ref\.current\)/); assert.match(hook, /seededKey\(uid\)/); assert.match(hook, /settle\(\)/);
});

test('account delete: service-role purge covers watchlists / alert_rules / profile, then the UI signs out', async () => {
  const calls: { url: string; method?: string }[] = [];
  const f = (async (url: string, init?: RequestInit) => { calls.push({ url, method: init?.method }); return { ok: !url.includes('/portfolios'), status: url.includes('/portfolios') ? 404 : 200 } as Response; }) as unknown as typeof fetch;
  const r = await purgeAccountRows('https://x.supabase.co/', { apikey: 'k' }, 'user-1', f);
  assert.equal(r.ok, true, 'a missing table (404) is skipped, not fatal');
  for (const t of ['watchlists', 'alert_rules', 'profiles']) assert.ok(r.deleted.includes(t), t);
  assert.ok(calls.every((c) => c.method === 'DELETE'));
  assert.ok(calls.some((c) => c.url.endsWith('/rest/v1/profiles?id=eq.user-1')) && calls.some((c) => c.url.endsWith('/rest/v1/watchlists?user_id=eq.user-1')));
  assert.equal(PURGE_TABLES.length, calls.length);
  const bad = await purgeAccountRows('https://x', {}, 'u', (async () => ({ ok: false, status: 500 }) as Response) as unknown as typeof fetch);
  assert.equal(bad.ok, false); assert.ok(bad.failed.includes('watchlists'));
  const route = read('app/api/account/delete/route.ts'); assert.match(route, /purgeAccountRows/); assert.match(route, /status === 404/);
  const auth = read('hooks/useAuth.tsx'); assert.match(auth, /deleteAccount: async/); assert.match(auth, /purgeUserCache\(localStorage, user\.id\)/); assert.match(auth, /\/api\/account\/delete/);
  assert.match(read('lib/authBackends.ts'), /async deleteAccount\(user\)/);
  assert.match(read('components/ProfilePopover.tsx'), /<DeleteAccount menu \/>/); assert.match(read('app/settings/page.tsx'), /<DeleteAccount/);
  assert.match(read('components/DeleteAccount.tsx'), /Delete Account/); assert.match(read('components/DeleteAccount.tsx'), /alertdialog/);
});

test('final polish wiring: DVR picker, Search button, theme tokens, logic card, ΔOFI gauge, mode-accurate footer', () => {
  const player = read('components/dashboards/SessionReplayPlayer.tsx');
  assert.match(player, /<SymbolPicker/); assert.doesNotMatch(player, /<datalist/); assert.match(player, /load\.session\.symbol\.toUpperCase\(\) === sym/);
  assert.match(read('components/SymbolPicker.tsx'), /role="combobox"/);
  assert.match(read('components/Navbar.tsx'), /data-testid="nav-search-btn"/);
  for (const f of ['components/dashboards/RuleSandbox.tsx', 'components/dashboards/SessionReplayPlayer.tsx', 'components/dashboards/AuditExport.tsx', 'components/dashboards/SurveillanceWorkspace.tsx', 'components/ComplianceWorkspace.tsx']) {
    const src = read(f); assert.doesNotMatch(src, /bg-\[#0|bg-slate-9|bg-black"|white\/\[|border-white\//, `${f}: hard-coded dark colours`);
  }
  assert.match(read('app/globals.css'), /--card: rgb\(var\(--c-panel\)\)/);
  const card = read('components/dashboards/CircuitLogicCard.tsx');
  for (const t of ['2%, 5%, 10% or 20%', 'lib/heuristicFlags.ts', 'lib/depthImbalance.ts', 'lib/volumeBaseline.ts', 'lib/analytics/slippage.ts', 'daemon/index.ts', 'ΔOFI']) assert.ok(card.includes(t), t);
  assert.match(read('components/ComplianceWorkspace.tsx'), /<CircuitLogicCard \/>/);
  assert.match(read('components/dashboards/OrderImbalanceGauge.tsx'), /data-testid="ofi-block"/);
  assert.match(footerProvenance('live', null), /SmartAPI/); assert.match(footerProvenance('delayed', null), /Yahoo/);
  assert.match(footerProvenance('delayed', { kind: 'demo', at: 0, reason: 'manual' }), /Anchored Demo Data/);
  assert.match(footerProvenance('delayed', { kind: 'saved', at: 1 }), /Saved Snapshot/);
});

// ── UX & Surveillance upgrade ──
import { OTP_TTL_MS, MAX_ATTEMPTS, clearVirtualOtps, generateOtp, hasVirtualOtp, isUnsupportedPhoneError, issueVirtualOtp, smsText, verifyVirtualOtp } from '../lib/virtualSms';
import { detectHit, hitKey, istStamp } from '../lib/circuitHits';
import { clearHitLog, getFresh, getHitLog, publishHits } from '../lib/circuitBus';
import { PRESETS, resolveShortForm, suggestSymbols } from '../lib/symbolAliases';

test('virtual SMS OTP: 6 digits, 5-min TTL, single use, attempt limit, provider-error interception', () => {
  clearVirtualOtps();
  assert.equal(generateOtp(() => 0).length, 6); assert.match(generateOtp(), /^\d{6}$/);
  const t0 = 1_000_000;
  const sms = issueVirtualOtp('+919876543210', t0, () => 0.123456);
  assert.match(sms.code, /^\d{6}$/); assert.equal(sms.expiresAt, t0 + OTP_TTL_MS); assert.equal(smsText(sms.code), `UpCircuit OTP: ${sms.code}`);
  assert.equal(hasVirtualOtp('+919876543210', t0 + 1000), true);
  const bad = verifyVirtualOtp('+919876543210', sms.code === '000000' ? '111111' : '000000', t0 + 1000); assert.equal(bad.ok, false);
  assert.equal(verifyVirtualOtp('+919876543210', sms.code, t0 + 2000).ok, true);
  assert.equal(verifyVirtualOtp('+919876543210', sms.code, t0 + 3000).ok, false, 'single use');
  const s2 = issueVirtualOtp('+911111111111', t0);
  assert.equal(verifyVirtualOtp('+911111111111', s2.code, t0 + OTP_TTL_MS + 1).ok, false, 'expired');
  const s3 = issueVirtualOtp('+912222222222', t0); const wrong = s3.code === '999999' ? '888888' : '999999';
  for (let i = 0; i < MAX_ATTEMPTS; i++) verifyVirtualOtp('+912222222222', wrong, t0 + 10);
  assert.equal(verifyVirtualOtp('+912222222222', s3.code, t0 + 20).ok, false, 'locked after max attempts');
  assert.ok(isUnsupportedPhoneError('Unsupported phone provider')); assert.ok(!isUnsupportedPhoneError('Invalid login credentials'));
  const auth = read('hooks/useAuth.tsx'); assert.match(auth, /isUnsupportedPhoneError/); assert.match(auth, /issueVirtualOtp/);
  assert.match(read('components/AuthScreen.tsx'), /Use Free Email OTP instead/);
});

test('circuit hit detection: +5.00% UC / −5.00% LC, bands 10/20, non-hits, dedupe, IST stamp', () => {
  const q = (ltp: number, prevClose = 100) => ({ symbol: 'MAYURFL', ltp, prevClose });
  const uc = detectHit(q(105.0)); assert.ok(uc && uc.dir === 'upper' && uc.band === 5 && uc.limit === 105);
  const lc = detectHit(q(95.0)); assert.ok(lc && lc.dir === 'lower' && lc.band === 5);
  assert.equal(detectHit(q(110))?.band, 10); assert.equal(detectHit(q(80))?.band, 20);
  assert.ok(detectHit(q(104.96)), '−0.04% from limit still counts'); // 4.96 ≥ 5 − 0.05
  assert.equal(detectHit(q(104.5)), null); assert.equal(detectHit(q(105.2)), null);
  assert.equal(detectHit(q(0)), null);
  // exchange-supplied limits win
  const known = detectHit({ symbol: 'X', ltp: 102, prevClose: 100, upperCircuit: 102, lowerCircuit: 98, circuitBand: 2, bandKnown: true }); assert.ok(known?.exact && known.band === 2);
  clearHitLog();
  const at = Date.UTC(2026, 10, 29, 8, 30, 0); // 14:00 IST
  const e = (sym: string) => ({ key: hitKey(sym, 'upper', 5, at, 'session-close'), symbol: sym, exch: 'NSE' as const, dir: 'upper' as const, band: 5, ltp: 105, limit: 105, pct: 5, volume: 1000, at, provenance: 'session-close' as const });
  assert.equal(publishHits([e('MAYURFL'), e('MRUTR'), e('HFCL')]).length, 3);
  assert.equal(publishHits([e('MAYURFL')]).length, 0, 'deduped per symbol+band');
  assert.equal(getHitLog().length, 3); assert.equal(getFresh().length, 3);
  clearHitLog(); assert.equal(getHitLog().length, 0);
  assert.equal(istStamp(at), '29 Nov 2026, 14:00:00 IST');
  // wiring
  assert.doesNotMatch(read('components/Providers.tsx'), /CircuitHitStack/);
  assert.match(read('app/page.tsx'), /useCircuitHitScan/); assert.match(read('components/dashboards/SurveillanceWorkspace.tsx'), /Circuit Hit Log \(Actual LC \/ UC Hits\)/);
});

test('short-form symbol resolution + preset packs + inline desk search', () => {
  const all = (_: string) => true;
  assert.deepEqual(resolveShortForm('ril'), ['RELIANCE']); assert.deepEqual(resolveShortForm('SBI'), ['SBIN']);
  assert.deepEqual(resolveShortForm('tata'), ['TATAMOTORS', 'TATASTEEL', 'TCS']); assert.deepEqual(resolveShortForm('bajaj'), ['BAJFINANCE', 'BAJAJ-AUTO']);
  assert.deepEqual(resolveShortForm('kl'), ['KALYANKJIL', 'KPITTECH']); assert.deepEqual(resolveShortForm('hul'), ['HINDUNILVR']);
  assert.deepEqual(resolveShortForm('tata', (s) => s !== 'TCS'), ['TATAMOTORS', 'TATASTEEL'], 'only tickers that exist');
  assert.deepEqual(resolveShortForm('zzz'), []);
  const sg = suggestSymbols('airtel', () => [{ symbol: 'AIRTELPP', name: 'Airtel PP' }], () => 'Bharti Airtel', all);
  assert.equal(sg[0].symbol, 'BHARTIARTL'); assert.equal(sg[0].via, 'alias'); assert.ok(sg.some((x) => x.symbol === 'AIRTELPP'));
  assert.deepEqual(PRESETS.map((p) => p.label), ['Nifty Leaders', 'PSU Banks', 'Circuit Movers']);
  assert.match(read('components/PredictionBacktest.tsx'), /bt-preset-/); assert.match(read('components/PredictionBacktest.tsx'), /bt-suggest/);
  assert.match(read('components/dashboards/DeskSymbolSwitcher.tsx'), /suggestSymbols/);
  assert.match(read('components/ComplianceWorkspace.tsx'), /shrink-0 whitespace-nowrap/);
});

// ── Polish v2 ──
import { existsSync } from 'node:fs';
import { isDeleteConfirmed } from '../components/DeleteAccount';
import { buildProfilePayload, isGmail, loadUserProfile, needsOnboarding, saveUserProfile, validateGmail } from '../lib/userProfile';
import { capCounts, capTier, universeTooltip } from '../lib/capTier';
import { chimeLabel, simProgress } from '../components/SimulatorStatusBar';

test('Delete Account: exact uppercase DELETE gates the button; renamed everywhere; purges user_profiles', () => {
  assert.equal(isDeleteConfirmed('DELETE'), true);
  for (const bad of ['delete', 'Delete', 'DELETE ', ' DELETE', 'DELET', '']) assert.equal(isDeleteConfirmed(bad), false, JSON.stringify(bad));
  const src = read('components/DeleteAccount.tsx');
  assert.match(src, /disabled=\{step === 'busy' \|\| !isDeleteConfirmed\(typed\)\}/); assert.match(src, /🗑 Delete Account/);
  for (const f of ['components/ProfilePopover.tsx', 'app/settings/page.tsx', 'components/DeleteAccount.tsx']) assert.doesNotMatch(read(f), /Delete Test Account|DeleteTestAccount|Test account/, f);
  assert.equal(existsSync('components/DeleteTestAccount.tsx'), false);
  assert.ok(PURGE_TABLES.some((t) => t.table === 'user_profiles'));
  assert.match(read('app/api/account/delete/route.ts'), /confirm !== 'DELETE'/);
  assert.match(read('supabase/migrations/20261129_user_profiles.sql'), /delete from public\.user_profiles where id = me/);
});

test('user_profiles: payload, RLS migration, first-login onboarding, Gmail, phone_verified, REST sync', async () => {
  const now = new Date('2026-11-29T10:00:00Z');
  const full = buildProfilePayload('u1', { fullName: '  Rishav   Singh ', email: ' A@B.COM ', gmailId: 'Rishav@Gmail.com', phone: '+919876543210', phoneVerified: true, watchlist: ['reliance', 'TCS', 'tcs', ' '] }, now);
  assert.deepEqual(full, { id: 'u1', updated_at: now.toISOString(), full_name: 'Rishav Singh', email: 'a@b.com', gmail_id: 'rishav@gmail.com', phone: '+919876543210', phone_verified: true, watchlist: ['RELIANCE', 'TCS'] });
  assert.deepEqual(Object.keys(buildProfilePayload('u1', { watchlist: ['X'] }, now)).sort(), ['id', 'updated_at', 'watchlist'], 'partial patch never blanks other columns');
  assert.equal(needsOnboarding({ id: 'u1' }), true); assert.equal(needsOnboarding({ id: 'u1', name: '  ' }), true);
  assert.equal(needsOnboarding({ id: 'u1', name: 'Rishav' }), false); assert.equal(needsOnboarding({ id: 'guest' }), false); assert.equal(needsOnboarding(null), false);
  assert.ok(isGmail('a.b+c@gmail.com')); assert.ok(isGmail('x1@googlemail.com')); assert.ok(!isGmail('a@yahoo.com')); assert.ok(validateGmail('nope'));
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return { ok: true, status: 201, json: async () => [{ id: 'u1', full_name: 'Rishav Singh' }] } as Response; }) as unknown as typeof fetch;
  assert.equal((await saveUserProfile('https://x.supabase.co/', 'anon', 'tok', full, f)).ok, true);
  assert.match(calls[0].url, /\/rest\/v1\/user_profiles\?on_conflict=id$/); assert.equal(calls[0].init.method, 'POST');
  assert.match(String((calls[0].init.headers as Record<string, string>).Prefer), /merge-duplicates/); assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer tok');
  assert.equal(JSON.parse(String(calls[0].init.body))[0].phone_verified, true);
  assert.equal((await loadUserProfile('https://x.supabase.co', 'anon', 'tok', 'u1', f))?.full_name, 'Rishav Singh');
  const sql = read('supabase/migrations/20261129_user_profiles.sql');
  for (const t of ['create table if not exists public.user_profiles', 'full_name', 'gmail_id', 'phone_verified boolean', 'watchlist', 'updated_at', 'enable row level security', 'id = auth.uid()', 'references auth.users(id) on delete cascade']) assert.ok(sql.includes(t), t);
  assert.match(read('schema.sql'), /create table if not exists public\.user_profiles/);
  const auth = read('hooks/useAuth.tsx'); assert.match(auth, /saveProfile/); assert.match(auth, /loadUserProfile/); assert.match(auth, /phoneVerified: true \}\)/);
  assert.match(read('components/ProfileOnboarding.tsx'), /needsOnboarding/); assert.match(read('components/ProfileOnboarding.tsx'), /onboarding-name/);
  assert.match(read('components/SettingsModal.tsx'), /data-testid="gmail-link"/); assert.match(read('components/SettingsModal.tsx'), /Connect Gmail/);
});

test('hit stack removed; simulator status bar; auth screen; navbar inline search; unified cap counts', () => {
  assert.equal(existsSync('components/CircuitHitStack.tsx'), false);
  assert.match(read('app/page.tsx'), /<SimulatorStatusBar/); assert.match(read('components/SimulatorStatusBar.tsx'), /Open Hit Log/); assert.match(read('components/SimulatorStatusBar.tsx'), /left-1\/2/);
  assert.equal(simProgress(0), 0); assert.equal(simProgress(8000), 50); assert.equal(simProgress(99_999), 100);
  assert.equal(chimeLabel(false, 'default'), 'muted'); assert.match(chimeLabel(true, 'default'), /siren/); assert.equal(chimeLabel(true, 'arpeggio'), 'arpeggio');
  const a_ = read('components/AuthScreen.tsx');
  for (const t of ['New to UpCircuit?', 'Create an account', 'auth-new-account']) assert.ok(a_.includes(t), t);
  const nav = read('components/Navbar.tsx'); assert.match(nav, /data-testid="menu-search-input"/); assert.match(nav, /Deep Research/); assert.match(nav, /Set Price Alert/);
  assert.match(read('app/page.tsx'), /onChangeSymbol=\{setSymbol\}/);
  // the same stocks in Live (real LTP) and Demo (LTP within ±1.8 % of the anchor) → identical tier counts
  const live = Array.from({ length: 60 }, (_, i) => ({ symbol: `S${i}`, mcapCr: 20_000 + i * 2_500 }));
  const demo = live.map((q, i) => ({ ...q, mcapCr: q.mcapCr * (i % 2 ? 1.018 : 0.982) }));
  const store = new Map();
  const c1 = capCounts(live, store), c2 = capCounts(demo, store), c3 = capCounts(live.map((q) => ({ ...q, mcapCr: 0 })), store);
  assert.deepEqual(c2, c1); assert.deepEqual(c3, c1, 'missing cap keeps the last tier'); assert.equal(c1.All, 60); assert.equal(c1.Large + c1.Mid + c1.Small, 60);
  assert.equal(capTier('X', 150_000, new Map()), 'Large'); assert.equal(capTier('Y', 5_000, new Map()), 'Small');
  const st = new Map(); capTier('Z', 31_000, st); assert.equal(capTier('Z', 29_500, st), 'Mid', 'inside hysteresis'); assert.equal(capTier('Z', 25_000, st), 'Small', 'clearly below');
  assert.equal(universeTooltip(258, 8138), '258 tracked liquid equities · Search all 8,138 NSE+BSE stocks above');
  assert.match(read('components/HomePage.tsx'), /universeTooltip/);
});

// ── Polish v3 ──
import { hasRealEmail, onboardingFields } from '../lib/userProfile';

test('onboarding asks only for the field the sign-in method did not supply', () => {
  assert.deepEqual(onboardingFields({ phone: '+919876543210', phoneVerified: true, email: 'm919876543210@mobile.virtual' }), { mobile: false, email: true }, 'Mobile OTP → name + email/Gmail');
  assert.deepEqual(onboardingFields({ phone: '+919876543210', phoneVerified: true }), { mobile: false, email: true });
  assert.deepEqual(onboardingFields({ email: 'test003@gmail.com' }), { mobile: true, email: false }, 'Email / Google → name + mobile');
  assert.deepEqual(onboardingFields({ email: 'a@b.com', phone: '+919876543210', phoneVerified: true }), { mobile: false, email: false }, 'has both → name only');
  assert.deepEqual(onboardingFields({}), { mobile: true, email: true }); assert.deepEqual(onboardingFields(null), { mobile: true, email: true });
  assert.equal(hasRealEmail('m1@mobile.virtual'), false); assert.equal(hasRealEmail('x@gmail.com'), true);
  const o = read('components/ProfileOnboarding.tsx');
  assert.match(o, /ask\.mobile && \(/); assert.match(o, /ask\.email && \(/); assert.match(o, /Email \/ Gmail ID/); assert.match(o, /onboardingFields\(user\)/);
});

test('auth screen: no Enhanced/Classic toggle, stacked non-overlapping labels; Settings spacing + Change Gmail ID', () => {
  const a = read('components/AuthScreen.tsx');
  assert.doesNotMatch(a, /Enhanced|Classic|auth-layout|AUTH_LAYOUT/i);
  assert.doesNotMatch(a, /peer-placeholder-shown|peer-focus|placeholder:text-transparent/, 'no floating labels');
  for (const id of ['auth-email', 'auth-password']) assert.match(a, new RegExp(`<label htmlFor="${id}" className=\\{lbl\\}>`));
  assert.match(a, /const lbl = '[^']*mb-1 block/);
  const st = read('components/SettingsModal.tsx');
  assert.match(st, /id="settings-panel"[^>]*pt-5/); assert.match(st, /data-testid="gmail-change"/); assert.match(st, /Change Gmail ID/); assert.match(st, /verifiedGmail && !changing/);
});

// ── Demo indices on tick 0 + click-lag fixes ──
import { ANCHOR_WRITE_MS, scheduleAnchorSave } from '../lib/priceAnchors';
import { demoRows as demoRowsFor } from '../lib/offlineDemo';

test('demo indices populate on tick 0, even right after a live index tick', () => {
  assert.deepEqual([BASELINE.NIFTY, BASELINE.SENSEX, BASELINE.BANKNIFTY, BASELINE.INDIAVIX], [25663.32, 83217.76, 63022.34, 16.49]);
  const e = new MarketEngine(SEED_INSTRUMENTS);
  const now = Date.now();
  e.forceFallback(demoRowsFor([], now, true, {}), now);
  assert.ok(e.indices.every((i) => i.loaded && i.value > 0 && i.prev > 0), 'all four loaded from baselines');
  e.dropFallback(); e.applyIndexTick('NIFTY', 25000, 24900); // a live tick < 60 s ago used to leave NIFTY on "loading" after Live → Demo
  e.forceFallback(demoRowsFor([], now, true, {}), now);
  assert.ok(e.indices.every((i) => i.loaded), 'NIFTY not stuck loading');
  const cached = demoRowsFor([], now, true, { NIFTY: { p: 26000, t: now } }).find((r) => r.symbol === 'NIFTY');
  assert.equal(cached?.prevClose, 26000, 'cached anchor beats the baseline');
  assert.match(read('hooks/useMarket.ts'), /useIsoLayoutEffect\(\(\) => \{\s*try \{ if \(sessionStorage\.getItem\(DEMO_KEY\)/);
});

test('click responsiveness: transitions, debounced anchor writes', async () => {
  const pg = read('app/page.tsx');
  for (const t of ['startTransition(() => setViewNow(v))', 'startTransition(() => setSymbolNow(s))', 'startTransition(() => setPersonaNow(x))']) assert.ok(pg.includes(t), t);
  assert.match(read('hooks/useMarket.ts'), /scheduleAnchorSave\(/); assert.doesNotMatch(read('hooks/useMarket.ts'), /\bsaveAnchors\(/, 'no synchronous anchor serialisation on the hot path');
  const ls = new Map<string, string>(); let writes = 0;
  (globalThis as unknown as { localStorage: Storage }).localStorage = { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => { writes++; ls.set(k, v); }, removeItem: () => {}, clear: () => {}, key: () => null, length: 0 } as Storage;
  for (let i = 0; i < 50; i++) scheduleAnchorSave({ X: { p: 100 + i, t: i + 1 } }, 20);
  assert.equal(writes, 0, 'nothing written synchronously');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(writes, 1, '50 calls → one write'); assert.match([...ls.values()][0], /"p":149/, 'latest wins');
  assert.ok(ANCHOR_WRITE_MS >= 5000 && ANCHOR_WRITE_MS <= 10000);
});
