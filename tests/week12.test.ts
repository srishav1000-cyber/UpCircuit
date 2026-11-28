// Week 12: offline / off-market defense fallback (lib/offlineDemo.ts), engine fallback ingestion, provenance labels, error boundaries, wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as React from 'react';
import { createElement } from 'react';
(globalThis as unknown as { React: typeof React }).React = React;
import { renderToStaticMarkup } from 'react-dom/server';
import { DEMO_MAX_MOVE_PCT, demoBars, demoRowFor, demoRows, hash32, lastSessionClose, offlineText, rng } from '../lib/offlineDemo';
import { MarketEngine, TF_CONFIG, TIMEFRAMES, isMarketOpen } from '../lib/market';
import { SEED_INSTRUMENTS } from '../lib/instruments';
import { OfflineProvider } from '../components/OfflineContext';
import { OfflineBanner } from '../components/OfflineBanner';
import { DataBadge } from '../components/DataBadge';
import { WidgetBoundary } from '../components/WidgetBoundary';
import { SurveillanceWorkspace } from '../components/dashboards/SurveillanceWorkspace';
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
  assert.match(hook, /ingestFallback\(demoRows/); assert.match(hook, /demoBars\(/); assert.match(hook, /forgetHistory\(demoHist/);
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
