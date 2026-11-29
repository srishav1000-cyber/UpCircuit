// Offline / off-market defense smoke test (Playwright, headless Chromium).
// The browser clock is frozen on a SATURDAY 11:00 IST, every non-localhost request is aborted (no Yahoo, SmartAPI, Supabase, CDN),
// and the app is started with no env. It then signs up a local demo account and walks every lens, nav item, route and drawer.
// Usage: npm run build && npx next start -p 3100 &   BASE=http://localhost:3100 node scripts/e2e-offline.cjs
// Fails (exit 1) on: an error-boundary screen, the "unavailable" gate, a spinner / "Loading" still visible after the budget, a pageerror, or an empty widget.
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:3100';
const SAT_IST_11 = new Date('2026-11-28T05:30:00Z'); // Saturday
const BUDGET = Number(process.env.BUDGET_MS || 20000);
const problems = []; const log = (ok, name, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); if (!ok) problems.push(name + (extra ? ' — ' + extra : '')); };
const BAD = /Something went wrong|Application error|Market data is temporarily unavailable|Unhandled Runtime Error|This page could not be found/i;
(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'], executablePath: process.env.CHROME || undefined });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  await ctx.route((u) => !['localhost', '127.0.0.1'].includes(u.hostname), (r) => r.abort());
  const page = await ctx.newPage();
  await page.clock.install({ time: SAT_IST_11 });
  const errs = []; page.on('console', (m) => { if (m.type() === 'error' && process.env.VERBOSE) console.log('   console.error:', m.text().slice(0, 200)); }); page.on('pageerror', (e) => errs.push(String(e.message || e).slice(0, 160)));
  const settle = async (ms = 1500) => { await page.clock.runFor(ms); await page.waitForTimeout(250); };
  const stuck = () => page.evaluate(() => [...document.querySelectorAll('[aria-busy="true"], .animate-spin, [data-loading="true"]')].filter((e) => e.offsetParent !== null).length + (/\bLoading[….]|Connecting to SmartAPI/i.test(document.body.innerText) ? 1 : 0));
  const check = async (name) => {
    let t = 0; while (t < BUDGET && (await stuck())) { await settle(1000); t += 1000; }
    const body = await page.evaluate(() => document.body.innerText);
    const bad = body.match(BAD);
    log(!bad && !(await stuck()), name, bad ? `shows "${bad[0]}"` : (await stuck()) ? 'still loading after budget' : '');
  };
  // routes that need no sign-in
  for (const p of ['/login', '/status', '/privacy', '/terms', '/disclaimer', '/data-licence', '/reset-password', '/settings', '/no-such-route']) {
    await page.goto(BASE + p, { waitUntil: 'domcontentloaded' }).catch(() => {}); await settle(2500); await page.waitForLoadState('domcontentloaded').catch(() => {});
    const body = await page.evaluate(() => document.body.innerText);
    if (p === '/settings') log(/\/settings/.test(page.url()) && /read-only/i.test(body) && /Sign in to edit/i.test(body), 'signed-out /settings is a read-only guest view (no redirect)', page.url());
    log(p === '/no-such-route' ? /not found|404/i.test(body) : !BAD.test(body) && body.length > 40, `route ${p}`);
  }
  // sign up a local demo account
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await settle(2000);
  const hasAuth = await page.locator('[data-testid=auth-card]').count();
  if (hasAuth) {
    await page.click('[data-testid=auth-tab-signup]').catch(() => {});
    await page.fill('[data-testid=auth-fullname]', 'Defense Tester');
    await page.fill('[data-testid=auth-email]', `defense${Date.now()}@example.com`);
    await page.fill('[data-testid=auth-password]', 'Defense#2026pass');
    await page.locator('[data-testid=plan-full]').check({ force: true }).catch(() => {}); await page.locator('[data-testid=role-day]').check({ force: true }).catch(() => {});
    await page.click('[data-testid=auth-submit]'); await settle(3000);
  }
  await page.getByRole('button', { name: /I understand/i }).click({ timeout: 2000 }).catch(() => {});
  await page.locator('[data-testid=disclosure-accept]').click({ timeout: 6000 }).catch(() => {});
  await settle(1500);
  for (let i = 0; i < 20 && !(await page.locator('[data-testid=offline-banner]').count()); i++) await settle(1000);
  log((await page.locator('[data-testid=offline-banner]').count()) === 1, 'offline banner is shown (provenance)');
  await check('signed-in landing (Discovery Hub)');
  const shot = (n) => page.screenshot({ path: `/tmp/e2e-${n}.png` }).catch(() => {});
  await shot('hub'); console.log('   hub text:', (await page.evaluate(() => document.body.innerText)).slice(0, 160).replace(/\n+/g, ' | '));
  // nav views
  for (const v of ['terminal', 'compliance', 'home']) {
    const el = page.locator(`[data-testid=nav-${v}]`); if (!(await el.count())) { log(false, `nav ${v}`, 'missing'); continue; }
    await el.first().click(); await settle(1500); await check(`nav ${v}`); await shot(`nav-${v}`);
  }
  // lenses
  await page.locator('[data-testid=nav-terminal]').first().click(); await settle(1500);
  for (const id of ['day', 'retail', 'institutional', 'executive']) {
    const trig = page.locator('[data-testid=persona-dropdown-trigger]'); if (!(await trig.count())) { log(false, `lens ${id}`, 'dropdown missing'); continue; }
    await trig.first().click(); await settle(300);
    const opt = page.locator(`[data-persona=${id}]`).first(); if (!(await opt.count())) { log(false, `lens ${id}`, 'option missing'); continue; }
    await opt.click(); await settle(2000); await check(`lens ${id}`); await shot(`lens-${id}`);
  }
  // header must keep the search box at laptop width (regression: actions row used to squeeze it to 0 px)
  await page.getByRole('button', { name: /I understand/i }).click({ timeout: 1500 }).catch(() => {});
  const sw = await page.evaluate(() => { const el = [...document.querySelectorAll('input[data-testid="search-input"]')].find((e) => e.offsetParent); return el ? el.getBoundingClientRect().width : 0; });
  log(sw >= 100, 'search box visible at 1440 px', `${Math.round(sw)} px`);
  // drawers / modals from the terminal chrome
  for (const [label, re] of [['Methodology drawer', /Methodology/], ['Telemetry modal', /Telemetry/], ['Platform specs modal', /Platform Specs|Week 7 Specs/], ['Watchlist drawer', /^\s*.*Watchlist\s*$/]]) {
    const b = page.getByRole('button', { name: re }).first();
    if (!(await b.count())) { log(false, label, 'trigger missing'); continue; }
    await b.click({ timeout: 4000 }).catch(() => {}); await settle(1200); await check(label); await shot('drawer-' + label.split(' ')[0].toLowerCase());
    await page.keyboard.press('Escape'); await settle(400);
  }
  // compliance / surveillance desk: defense walkthrough + sandbox buttons
  await page.locator('[data-testid=nav-compliance]').first().click(); await settle(1500);
  for (const [label, re] of [['Defense Walkthrough', /Defense Walkthrough/], ['Historical Session Replay tab', /Historical Session Replay/], ['Synthetic Burst Demo tab', /Synthetic Burst Demo/]]) {
    const b = page.getByText(re).first();
    if (!(await b.count())) { log(false, label, 'missing'); continue; }
    await b.click({ timeout: 4000 }).catch(() => {}); await settle(1500); await check(label);
  }
  // Market DVR offline: no recorded session reachable → the labelled synthetic session must load and play
  await page.getByText(/Historical Session Replay/).first().click().catch(() => {}); await settle(2500);
  const synth = page.getByRole('button', { name: /Load labelled synthetic demo session/i }).first();
  if (await synth.count()) { await synth.click().catch(() => {}); await settle(2500); }
  const play = page.getByRole('button', { name: /^(▶ )?Play/ }).first();
  log((await play.count()) > 0, 'Market DVR playable offline (synthetic, labelled)');
  if (await play.count()) { await play.click().catch(() => {}); await page.clock.runFor(6000); await check('Market DVR playing'); await shot('dvr'); }
  await page.getByText(/Synthetic Burst Demo/).first().click().catch(() => {}); await settle(800);
  const run = page.getByRole('button', { name: /Simulate Live Market Burst/ }).first();
  if (await run.count()) { await run.click().catch(() => {}); await page.clock.runFor(8000); await check('burst sandbox running'); await shot('burst'); }
  // Live / Demo presenter switch + empty-feed auto-fallback (the app is online to localhost, but the feed returns nothing)
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('[data-testid=nav-terminal]').first().click().catch(() => {}); await settle(2000);
  const body0 = await page.evaluate(() => document.body.innerText);
  log(/\b1,3[3-8]\d\.\d{2}\b|\b13[3-8]\d\.\d{2}\b/.test(body0), 'RELIANCE demo price anchored within ±2% of the 1361 baseline (cold cache)');
  log((await page.locator('[data-testid=mode-switch]').count()) >= 1, 'Live / Demo pill is present');
  await page.locator('[data-testid=mode-demo]').first().click().catch(() => {}); await settle(2500);
  log((await page.locator('[data-testid=offline-banner]').innerText().catch(() => '')).includes('Anchored Demo Data'), 'Demo switch shows the [Anchored Demo Data] banner');
  await check('after Demo switch');
  await page.route((u) => /\/api\/quotes/.test(u.pathname), (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"rows":[]}' }));
  await page.route((u) => /\/api\/bars\//.test(u.pathname), (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"bars":[]}' }));
  await page.locator('[data-testid=mode-live]').first().click().catch(() => {}); await settle(6000);
  log((await page.locator('[data-testid=offline-banner]').count()) === 1, 'online but empty feed on a weekend → auto-fallback banner');
  await check('empty-feed fallback populated');
  await page.unroute((u) => /\/api\/(quotes|bars)/.test(u.pathname)).catch(() => {});
  // mobile: no horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 }); await settle(800);
  for (const v of ['home', 'terminal', 'compliance']) {
    const el = page.locator(`[data-testid=nav-${v}]`).first(); if (await el.count()) { await el.click().catch(() => {}); await settle(1200); }
    const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    log(o.sw <= o.iw + 1, `390 px, no horizontal overflow (${v})`, `${o.sw} > ${o.iw}`); await shot('mobile-' + v);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  // pageerrors
  log(errs.length === 0, 'no uncaught page errors', errs.slice(0, 3).join(' | '));
  await browser.close();
  console.log(problems.length ? `\n${problems.length} problem(s)` : '\nAll offline checks passed'); process.exit(problems.length ? 1 : 0);
})();
