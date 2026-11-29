# UpCircuit — Real-Time Stock Market Analytics & Surveillance Platform for Indian Equities

**M.Sc. Data Science Capstone Project · Chanakya University**
Rishav Singh & Pratima Bastola

| | |
|---|---|
| Web app | https://upcircuit.vercel.app |
| Alert daemon | https://upcircuit-daemon.onrender.com (`/health`, `/healthz`) |

UpCircuit streams NSE equity data, charts it, and watches it. A Next.js terminal serves retail traders, analysts and risk/compliance staff; a separate always-on daemon evaluates alert rules against the live tick stream and pushes to closed-app phones. Everything shown is either live data or labelled **N/A** — values are never invented.

> **Not investment advice.** Heuristic flags, AI output and backtest numbers are screening aids. See [Compliance & limits](#compliance--limits).

---

## Architecture

```
 Angel One SmartAPI WebSocket (binary) ──► Next.js 14 app (Vercel)  ──► Supabase (Auth · Postgres + RLS · Realtime)
        │  Yahoo Finance fallback            Terminal · Discovery Hub · Compliance        ▲   ▲
        │                                                                                │   │ Realtime (alert_rules) + 5-min resync
        └──────────────► Alert daemon (Docker, Render) ── claim_alert_rule ──────────────┘   │
                          rule engine · lease HA · quiet hours                               │
                          │                                                                  │
                          ├─► Web Push (VAPID) ─► desktop / Android / iOS PWA ─► Service Worker ACK ─► /api/alerts/ack
                          └─► Resend e-mail
```

| Layer | Technology |
|---|---|
| Frontend | Next.js 14 (App Router), TypeScript, Tailwind CSS, TradingView **Lightweight Charts** |
| Data & auth | Supabase — Auth, PostgreSQL, Row-Level Security, Realtime |
| Live market data | Angel One **SmartAPI** WebSocket binary stream; Yahoo Finance fallback |
| Alert daemon | Node/TypeScript (`tsx`), containerised (`daemon/Dockerfile`), deployed on Render |
| Notifications | PWA (`app/manifest.ts` + `public/manifest.json`), multi-device VAPID Web Push, Service Worker ACK tracking, Resend transactional e-mail |
| Client libs | `jspdf`, `pdfjs-dist`, `tesseract.js`, `vader-sentiment`, `lucide-react`, `next-themes` |

## Key features

### Surveillance Desk (Compliance workspace)
- **Feed Health** monitor — feed state, last-tick age, daemon heartbeat (ages use the database clock, so browser skew cannot fake "stale").
- **Order Book Imbalance gauge** — exponentially level-weighted top-5 depth, `w_i = e^(−λ(i−1))`, λ = 0.5 (`lib/depthImbalance.ts`). Display only; alert rules use the raw ratio.
- **Intraday volume baseline** — 25 buckets of 15 minutes, median cumulative curve over completed sessions (≥ 10 required, 2 % floor, full-day fallback) (`lib/volumeBaseline.ts`).
- **Resting-order wall** and **rapid add/cancel** flags, always labelled *Heuristic Flag / Possible Manipulation Pattern* (enforced by a DB `CHECK`).
- **Heuristic backtest card** — deterministic run over 539,972 synthetic snapshots: 13.3 % precision, 100.0 % `spoof_wall` recall, 95.2 % `flicker` recall (`public/backtest-heuristics.json`). Labels come from the generator, so these figures describe the assumed noise model, **not** real-market manipulation.
- **Live Alert Deliveries** latency log: tick → daemon match → push accepted → service-worker ACK → displayed.
- Circuit-breaker register with audit hash chain, review workflow and RBAC (viewer / analyst / risk / compliance / admin).

### High-availability alert daemon (`daemon/`)
- **PostgreSQL lease election** — one leader, others stand by with a warm rule index (`daemon/lease.ts`, `acquire_daemon_lease`, DB-clock TTL, monotonic fencing `epoch`).
- SmartAPI ingestion → in-memory rule index → **rising-edge** crossing with cooldown; `claim_alert_rule(rule, window)` makes dispatch idempotent across daemons and the cron backstop.
- Rule kinds: `price_above/below`, `pct_up/down`, `circuit_proximity`, `volume_surge`, `order_imbalance_above/below`.
- **Timezone-aware quiet hours** (`user_quiet_hours`, IANA zone).
- **Multi-device fan-out** — VAPID Web Push to every registered desktop/Android/iOS-PWA device, plus Resend e-mail.

### Terminal & Discovery Hub (cross-device)
- Candlestick chart defaulting to **1D**; timeframes and indicators (EMA20, EMA50, VWAP, RSI) synced through Supabase (`preferences.ui`, newest-write-wins; defaults never overwrite saved choices).
- Persistent **MY FOCUS** basket (local + account, loaded before any starter seeding).
- Persona dashboards: **Retail Investor, Day Trader, Institutional Analyst, Executive / Risk Manager**.
- Portfolio import by **OCR / PDF / CSV**; watchlists, price alerts, PDF export.
- **Ask UpCircuit** AI copilot (Gemini) with human sign-off trail.
- Settings → *Cloud & Data* shows sync status and last-saved time; *Alert Channels* lists devices with Remove and a mobile setup guide.

### Compliance & limits
- Mandatory **SEBI risk / self-responsibility disclosure** modal on every fresh session or login (`components/RegulatoryDisclosureModal.tsx`, `lib/disclosure.ts`); acknowledgement timestamp stored in auth user metadata as an audit trail.
- Heuristic flags are never proof; the backtest is synthetic; AI output requires explicit sign-off (`ai_signoffs`).
- DPDP Act 2023 helpers: `export_my_data()`, `delete_my_data()` (+ `/api/account/delete`).

---

## Repository map

| Path | Contents |
|---|---|
| `app/` | Routes (`/`, `/terminal`, `/login`, `/settings`, `/status`, `/legal`), `app/api/*` (alerts, quotes, bars, market, copilot, ask, worker …), `manifest.ts` |
| `components/` | UI; `dashboards/` (personas, Surveillance workspace), `settings/` |
| `lib/` | Engines and shared logic (alerts, depth imbalance, volume baseline, cloud sync, disclosure …) |
| `daemon/` | Alert daemon: `index.ts`, `engine.ts`, `dispatcher.ts`, `lease.ts`, `baselines.ts`, `Dockerfile` |
| `scripts/` | Verification, RLS test, backtest, benchmark, instrument sync, daemon smoke test |
| `tests/` | `week10.test.ts`, `fixes.test.ts`, `week11.test.ts` (node:test) |
| `docs/` | Runbook, deployment, threat model, daemon notes, per-week SQL history |
| `schema.sql` | **Consolidated, idempotent production schema** (use this for new projects) |
| `public/` | `manifest.json`, icons, `sw.js`, `backtest-heuristics.json` |

---

## Setup

Requires Node 20+ (the daemon image uses Node 22) and a Supabase project.

```bash
git clone https://github.com/srishav1000-cyber/UpCircuit.git && cd UpCircuit
npm i
cp .env.example .env.local        # fill in values — never commit real keys
npm run sync:instruments          # download the NSE/Angel instrument master
npm run dev                       # http://localhost:3000
```

### Database
Open the Supabase SQL editor and run **`schema.sql`** once. It is idempotent (safe to re-run) and includes tables, indexes, RLS policies, grants, `SECURITY DEFINER` RPCs, the final function privilege allow-list and the Realtime publication for `alert_rules`. It supersedes the files in `docs/*.sql`, which are kept as history. To make yourself the first admin, follow the bootstrap comment at the top of `schema.sql`.

### Environment variables
Names only — see `.env.example` for comments. Server-only secrets must never use the `NEXT_PUBLIC_` prefix.

| Group | Variables |
|---|---|
| Supabase | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (server only), `NEXT_PUBLIC_AUTH_REQUIRED`, `NEXT_PUBLIC_APP_URL` |
| SmartAPI | `SMARTAPI_API_KEY`, `SMARTAPI_CLIENT_CODE`, `SMARTAPI_PASSWORD`, `SMARTAPI_TOTP_SECRET`, `NEXT_PUBLIC_SMARTAPI_API_KEY`, `SMARTAPI_SESSION_PUBLIC` |
| Web Push | `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_ENDPOINT_ALLOW`, `ALERT_ACK_SECRET` |
| E-mail | `RESEND_API_KEY`, `EMAIL_FROM` |
| AI / news | `GEMINI_API_KEY`, `GEMINI_MODEL`, `NEWS_RSS_URLS` |
| Instruments | `ANGEL_SCRIP_MASTER_URL`, `NSE_EQUITY_CSV_URL` |
| Ops | `CRON_SECRET`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `SENTRY_DSN`, `LOG_LEVEL`, `CSP_CONNECT_EXTRA` |
| Daemon | `PORT` (default 10000), `DAEMON_HA`, `DAEMON_LEASE_NAME`, `DAEMON_LEASE_TTL_S`, `DAEMON_LEASE_RENEW_MS`, `DAEMON_RESYNC_MS`, `DAEMON_STALL_MS`, `DAEMON_MAX_BACKOFF_MS` |

`ALERT_ACK_SECRET` must be identical on Vercel and the daemon (otherwise it is derived from `VAPID_PRIVATE_KEY`, which must then match).

### Alert daemon (Docker)
Build from the repo root; supply configuration at run time, not in the image.

```bash
docker build -f daemon/Dockerfile -t upcircuit-daemon .
docker run -d --name upcircuit-daemon -p 10000:10000 --env-file .env.daemon upcircuit-daemon
curl http://localhost:10000/health      # liveness (always 200)
curl http://localhost:10000/healthz     # readiness / diagnostics (503 if the leader's feed is silent in market hours)
```
Without Docker: `npm run daemon`. On Render, deploy as a Docker web service from `daemon/Dockerfile`. Run two instances for HA — the lease keeps one active. Details: `docs/WEEK9_DAEMON.md`, `docs/RUNBOOK.md`.

## Week 11 capstone

- **Multi-signal confirmation.** `confirmed_composite` mode keeps a spoof-wall / flicker candidate only if ≥ 2 of 3 agree: |OBI_λ| ≥ 0.35, 15-min volume surge R(t) ≥ 1.8, spread ≥ 1.5× its rolling median. Flags are tagged `Baseline Flag` or `Multi-Signal Confirmed`. `npx tsx scripts/backtest-heuristics.ts --out public/backtest-heuristics.json` regenerates the baseline-vs-composite comparison and the 5×4×4 sweep (synthetic data, no look-ahead; the volume↔episode link is an assumption, shown with sensitivity runs).
- **Threshold & Sensitivity Explorer** and **Slippage / Circuit-Lock Exit Risk** card in the Surveillance Desk (Day Trader too); N/A when the market is closed or no 5-level depth.
- **Surveillance Audit Pack.** Button in the Surveillance Desk downloads `upcircuit-surveillance-audit-<YYYY-MM-DD>.json` (SHA-256 sealed, secrets redacted) and opens a printable report. It is a white-box record of rules and readings, not investment advice and not a statement of regulatory compliance.
- Optional: `DEPTH_CONFIRM=1` on the daemon stores `depth_flags.confirmed_by`; apply `docs/WEEK11_CAPSTONE_SCHEMA.sql` (or the root `schema.sql`) first.

## Final Defense Demo Guide (Market Open vs. After-Hours Replay)

Every feature can be verified at any hour; the table says what each one shows live (09:15–15:30 IST, Mon–Fri) and what it shows otherwise. Nothing below needs a paid service.

| Feature (Surveillance Desk unless stated) | Market open | After hours / weekend |
|---|---|---|
| **Daily Market Surveillance Digest** | This session's peak R(t), OBI, circuit touches, flags, plus the day's persisted circuit register / daemon flags | Same data if any was persisted; otherwise the labelled **REPLAY** digest. "Show replay digest" forces it |
| **Alert & rule sandbox → "Simulate Live Market Burst"** | Works identically (own private state, never touches live quotes or stored records) | Same — press it, pick RELIANCE / TCS / INFY, watch R(t), the OBI gauge, `Baseline Flag` vs `Multi-Signal Confirmed`, and the *simulated* push + chime |
| **Holdings Surveillance & Liquidity Risk** (Retail lens; Executive and Institutional lenses via the risk engine) | Holdings + MY FOCUS vs flags (30 min), circuit proximity ≤ 2 %, visible exit depth for the stock being viewed | Circuit proximity from the last quotes; exit depth and flags show N/A rather than guesses |
| **Slippage & circuit-lock exit risk** | VWAP fill over live 5-level depth | N/A with the reason |
| **Threshold & Sensitivity Explorer**, backtest | Same (precomputed `public/backtest-heuristics.json`) | Same |
| **Export Surveillance Audit Pack** | JSON (SHA-256 sealed) + printable report incl. the digest | Same; depth-derived fields N/A |

**3-minute walkthrough.** (1) Open the Surveillance Desk → *Simulate Live Market Burst* at 4× speed. At ≈ 5 min of replay time R(t) becomes available; at 8 min TCS shows a **Baseline** wall (OBI only, normal volume — suppressed); at 10 min RELIANCE shows a **Multi-Signal Confirmed** wall (OBI + volume) and a simulated push; at 21 min INFY touches the upper circuit. (2) Scroll to the Digest — the same events are summarised with the suppression ratio. (3) Open Retail → the holdings badge. (4) *Export Surveillance Audit Pack*.

**CLI.** `npm run eod:digest -- --offline` prints the deterministic replay digest; with `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the environment (never committed) and a date that has persisted data, `npm run eod:digest -- --date 2026-11-18 --out digest.json` summarises that day from `market_ticks`, `circuit_events` and `depth_flags`.

**Week 11 polish.** Compliance tab is now visible for demo / local accounts too: without a Supabase account it shows a *surveillance lab* (replay sandbox, replay digest, ablation matrix, threshold explorer, Defense Walkthrough) so a reviewer needs no login or live feed. The **Defense Walkthrough** button (top of the desk) jumps to and outlines the five capstone contributions with their formulas and caveats. The **Signal Attribution & Ablation Matrix** compares OBI_λ alone, R(t) alone, spread alone, OBI∧R(t), the wall/flicker baseline and the composite on the 539,972-snapshot synthetic benchmark (`npm run backtest` regenerates it; on this benchmark OBI alone has the best F1 — the table says so). Switch the active stock from the top-right actions menu (**Switch Symbol…**, shortcut `/`) or the desk's inline stock box. `npm run eod:digest -- --offline` prints the replay digest.

**Honest limits.** The replay is synthetic and labelled so everywhere. The suppression ratio is the share of single-rule flags the filter would not alert on — a filtering ratio, not a measured false-positive rate (the labelled figure is the synthetic backtest's). Order-book depth is not persisted, so a past day's digest has no OBI readings (flags that OBI corroborated are still listed). Without a median volume profile, R(t) in the digest uses the session-average pace and says so. The sandbox's "push" is a local chime and an on-screen row; nothing is sent to any device. Heuristic flags are patterns in resting orders, not proof of manipulation, and nothing here is investment advice.

## Market DVR — Post-Market Historical Session Replay

After the close (or any time), replay one **actual recorded NSE session (09:15–15:30 IST, 375 one-minute bars)** from *Surveillance Desk → Alert & rule sandbox → "Historical Session Replay (09:15–15:30 IST)"* (the toggle next to "Synthetic Burst Demo", which is unchanged and still the default). The Compliance tab shows the same lab offline.

**API:** `GET /api/market/session-replay?symbol=RELIANCE&date=YYYY-MM-DD[&band=5|10|20][&synthetic=1]` — `date` defaults to the most recent *completed* weekday session (today only after 15:30 IST; NSE holidays are not modelled — the API reports the dates Yahoo actually carries when one is missing). Read-only, `no-store`, rate-limited; it never writes ticks and never touches live quotes.

**Source order & provenance badge** (always shown, e.g. `[Yahoo 1m Intraday Bars]`):
1. `[Supabase Recorded Ticks]` — persisted `market_ticks` for that symbol + IST date, only if the store is configured, the caller is authorised, and the rows cover ≥ 30 distinct minutes (per-minute OHLC from LTP, volume from cumulative-volume deltas; minutes with no tick are absent).
2. `[Yahoo 1m Intraday Bars]` — real 1-minute bars (`interval=1m&range=5d`; Yahoo keeps ~7 days, hence the last-5-trading-days picker).
3. `[Synthetic Fallback]` — a deterministic *generated* session, **only** when you click "Load labelled synthetic demo session" (`synthetic=1`) after both sources failed (e.g. offline tests); an amber banner says it is not market data.

**Frames** (`lib/sessionReplay.ts`, pure): IST time, OHLCV, running cumulative VWAP (typical price × volume), Opening Range (09:15–09:30) high/low with `forming / inside / above / below` state, 15-minute volume surge R(t) via `lib/volumeBaseline.ts` (`windowSurge`), and distance to the circuit limit (≤ 2 % flagged).

**Key Session Moments Log:** exact IST timestamps of Opening Range breakout/breakdown (first of each), R(t) ≥ 1.8 surges (one per excursion), VWAP crosses, and circuit-band approach/touch; click a row to jump the timeline there.

**Playback:** Play/Pause, Reset, scrubber (09:15–15:30), speeds `1× 2× 4× 8× 10×` (multiples of real time — 1× is 6 h 15 min per day) and **5-Min Express** (full day in 300 s = 75×). A minute's bar appears once that minute has closed. All playback state lives in the component; nothing is written anywhere.

**Honest limits**
- L2 depth heuristics (OBI, walls, add/cancel, spread) need live/recorded depth snapshots; on OHLCV-only replays they are **N/A** and never inferred from candles.
- R(t) uses the session-average pace of that day's own volume unless a 20-session median profile is supplied (the notes line says which) — coarser than live R(t).
- Circuit proximity is **N/A** unless a previous close exists (prior Yahoo session) **and** you choose the stock's price band (Yahoo carries no band; many large caps have none).
- Holidays are not modelled; a missing Yahoo session returns a clear error rather than a substitute.

Tests: `npm run test:replay` (`tests/week11-replay.test.ts`, also part of `npm test`).

## Verification

```bash
npm test                              # verify.ts + verify-auth.ts + tests/week10 · fixes · week11
npm run typecheck                     # tsc --noEmit
npx tsx scripts/backtest-heuristics.ts   # regenerate the synthetic heuristic backtest
npm run daemon:smoke                  # daemon vs local mock feed / Supabase / push service
bash scripts/rls-test.sh              # RLS + RPC assertions on a throw-away local PostgreSQL (needs server binaries)
RLS_SCHEMA_MODE=consolidated bash scripts/rls-test.sh   # same assertions against schema.sql, applied twice
npm run build                         # production build
```
Benchmarks (`npm run bench`) and the daemon smoke test use local mocks; they do not measure real SmartAPI or push-service latency.

## License & disclaimer
Academic capstone project. Market data is provided as-is and may be delayed or unavailable; nothing here is a recommendation to buy or sell any security.

## Week 12 — Offline / off-market defense mode, error boundaries, offline E2E

**Offline fallback (`lib/offlineDemo.ts`, `hooks/useMarket.ts`).** If no market source (Yahoo `/api/quotes`) answers twice in a row — a laptop with no Wi-Fi at the defense, a blocked network, a closed market with no saved data — the terminal no longer stops at an "unavailable" screen. It switches to **offline mode** and says so:

| Situation | Prices | Charts | Banner / badges |
|---|---|---|---|
| A saved real snapshot exists in this browser (`lib/snapshotCache.ts`) | the snapshot (real, with its date) | demo candles anchored on that price | amber **[Saved Snapshot]** strip; feed badges read **[Saved Snapshot + Demo]** |
| Nothing saved (fresh browser) | deterministic demo quotes (a pure function of the symbol, ±2.5 %, last close = previous weekday 15:30 IST) | deterministic demo candles for every timeframe, ending exactly on the price | amber **[Offline Demo Data]** strip; feed badges read **[Offline Demo]**; the price chart carries "[Offline Demo candles — not market data]" |

Rules: demo data never raises a circuit alert, is never e-mailed / pushed / logged as a tick, and is **never written to the saved snapshot** (`MarketEngine.fallback`). The first real batch replaces it, drops the demo candles and clears the banner (**Retry now** forces a fetch). Pure maths badges (`[Computed Math]`, `[N/A]`) keep their labels. Order-book depth stays **N/A** offline (nothing is invented); the Compliance tab's replay sandbox / Market DVR / ablation matrix run on their own labelled synthetic data and need no network.

**Error boundaries.** Every lens dashboard, the price chart, the Discovery Hub, the stock overview and the Compliance desk sit in a `WidgetBoundary` (a labelled "could not be displayed" card with *Retry*; reported to `/api/client-error`). `app/error.tsx` is the page-level fallback and the new `app/global-error.tsx` covers the root layout.

**Header.** The inline analysis actions now appear from 1600 px (below that they live in the actions menu), fixing the overlapping buttons / vanishing search box on 1440 px laptops.

**Offline E2E (`npm run e2e:offline`).** Playwright, headless Chromium, clock frozen on a Saturday 11:00 IST, every non-localhost request aborted. Against a running `next start` (`BASE=http://localhost:3100`) it checks the public routes, signs up a local demo account, accepts the disclosure, and walks the Hub, Terminal, Compliance and all four lenses plus the drawers, failing on an error screen, a stuck spinner, an uncaught page error, a missing offline banner or horizontal overflow at 390 px. Screenshots go to `/tmp/e2e-*.png`.

**Tests.** `npm test` now also runs `tests/week12.test.ts` (offline data determinism / bounds, engine fallback ingestion, provenance labels, boundaries, the signed-in Surveillance Desk rendering offline, wiring).

**Limitation.** Demo prices are simulated and say so everywhere they appear; they are not a recording of any real session. To show *real* data offline, load the terminal once online (it saves a snapshot after the first fetch) or use the Market DVR on a recorded session.

## Week 12 · Part 2 — auto-fallback, Live/Demo switch, price-anchored demo data

- **Off-market auto-fallback (even when online):** `useMarket` falls back to `[Saved Snapshot]` (if cached) or `[Offline Demo Data]` when the browser is offline, or when the live/Yahoo feed returns empty/failed data (1 miss outside 09:15–15:30 IST, 2 misses while open). Symbols Yahoo leaves out off-market are gap-filled with anchored demo data and replaced by the first real batch.
- **Live / Demo pill** (Navbar + offline banner, `data-testid=mode-switch`): one click between the live feed and *Anchored Demo Data*; Demo ignores live ticks, "Back to Live feed" restores them.
- **Price anchors:** every real quote/close is cached in `localStorage` key `upcircuit_price_anchors_v1`. All synthetic generators (`lib/offlineDemo.ts`, Market DVR synthetic session in `lib/sessionReplay.ts`, Burst Sandbox in `lib/surveillanceReplay.ts`) use `cachedRealPrice ?? baselinePrice` (`lib/priceAnchors.ts`) and keep intraday bars/ticks within ±1.8% of it (tests assert ±2%). Baselines (late Nov 2026: RELIANCE 1361, TCS 4150, INFY 1880, HDFCBANK 1740, ICICIBANK 1290, BHARTIARTL 1580, SBIN 825, ITC 475, LT 3590, HINDUNILVR 2480) are illustrative seeds, not quotes; other symbols get seeded sector-band prices. Exception: INFY in the Burst Sandbox deliberately climbs to its upper circuit.
- **Signed-out `/settings`** renders a read-only guest preferences view instead of redirecting.
- Verify: `npx tsc --noEmit && npm test && npm run build && npm run e2e:offline`.

## Week 12 · Part 3 — simulated Demo tick stream
- While Demo mode is on (Navbar/banner pill, or the all-demo off-market fallback) `useMarket` runs one `setInterval` every 1500 ms (`DEMO_TICK_MS`) that steps every demo quote, index card and the active chart candle with `demoStep` (`lib/offlineDemo.ts`): a smooth, deterministic mean-reverting walk hard-clamped to ±1.8 % (indices ±0.9 %) of the anchor (`upcircuit_price_anchors_v1` → `lib/priceAnchors.ts` baseline). It ignores the NSE closed clock and is cleared immediately on Live / unmount.
- Safety: only quotes flagged as fallback are stepped (`engine.demoTick` / `demoIndexTick`); they never reach the circuit / surge alert desk, price alerts (push / email), saved snapshots or the stored anchors.
- UI: the sub-header pill reads `● DEMO STREAM ACTIVE` (amber) and the Discovery Hub badge `ANCHORED DEMO PRICES` in Demo mode. The header no longer clips or wraps at 1280–1920 px (⌘K, wide Audio label and full action labels only at the widths that fit them).

## Week 12 · Final polish
- **Market DVR picker:** `components/SymbolPicker.tsx` — searchable autocomplete over the whole NSE + BSE master (≈8,138); a pick loads immediately and a stale session header is never shown. Top bar: `🔍 Search` button next to the active stock pill (opens the command palette).
- **Delete Account** (Profile menu + `/settings`; type `DELETE` in capitals to enable the button): Supabase → `POST /api/account/delete` (RPC `delete_my_data`, falling back to a service-role purge of watchlists / alert_rules / profile … via `lib/accountPurge.ts`, then the auth user); demo accounts → the local record. Local cache is purged and the user signed out, so the e-mail can sign up again.
- **Starter watchlist:** RELIANCE, TCS, HDFCBANK, INFY, ICICIBANK, SBIN, BHARTIARTL, TATAMOTORS — seeded once per user when the list is empty (new sign-up / first sign-in); fully editable afterwards and never re-seeded.
- **Theme:** surveillance / sandbox / replay / audit cards use theme tokens (`bg-panel`, `text-ink`, `border-ink/…`; CSS aliases `--card`, `--foreground`, `--border`) so Light and System-light are readable. Footer provenance text follows the data mode (Live / Saved Snapshot / Demo).
- **ΔOFI** (`lib/depthImbalance.ts`, shown on the depth gauge): eₙ per Cont, Kukanov & Stoikov (2014) between consecutive book snapshots, plus a normalised [−1, 1] value. It is a companion reading; the ≥ 2-of-3 confirmation still uses OBI_λ, R(t) and spread widening. Compliance → Alert rules has a collapsible “Circuit Breaker & Anomaly Detection Logic” card (bands, confirmation rule, source files).

## Week 12 — UX & surveillance fixes
- **Free mobile OTP fallback** (`lib/virtualSms.ts`, `components/VirtualSmsInbox.tsx`): when the phone provider is unsupported / offline / Demo, a 6-digit, 5-minute demo OTP appears in a floating "Virtual SMS Inbox" (Copy / Auto-fill). It does **not** prove phone ownership; the account/link is browser-local.
- **Circuit Hit Log**: `lib/circuitHits.ts` flags `|move| ≥ band − 0.05 %` (5/10/20; exchange limits when known) over *all* quotes on snapshot load, each tick and simulator runs; shared via `lib/circuitBus.ts` → Navbar popover, Surveillance "Circuit Hit Log" card, and the global `z-[9999]` `CircuitHitStack`.
- **Short forms** (`lib/symbolAliases.ts`): ril, sbi, hdfc, tata, bajaj, kl … in the desk search and the multi-symbol back-test (+ Nifty Leaders / PSU Banks / Circuit Movers presets).

## Week 12 — polish v2
- Hit cards no longer overlay the terminal; hits live in the Circuit Hit Log (top bar + Surveillance card). While the ⚡ simulator runs, a top-centre status bar (progress, alarm sound, **Open Hit Log**) shows on every screen.
- `user_profiles` (`supabase/migrations/20261129_user_profiles.sql`, also in `schema.sql`; RLS own-row): name, e-mail, Gmail ID, verified mobile, watchlist. First sign-in without a name shows an onboarding modal. **Run the migration before deploying** — without it the app still works and saves locally.
- **Delete Account** needs `DELETE` typed in capitals; `delete_my_data()` / the purge fallback also erase `user_profiles`.
- Auth screen: single Log In / Create-account layout with stacked labels (never overlap typed or autofilled text).
- Top-right symbol dropdown has an inline search; Large/Mid/Small counts use sticky tiers (`lib/capTier.ts`) so they match across Live / Saved / Demo.

## Week 12 — polish v3
- Onboarding asks only what is missing: Mobile OTP sign-in → Full Name + Email/Gmail; Email/Google sign-in → Full Name + Mobile.
- Settings: tab panel has top padding; a Google-verified Gmail ID collapses behind **Change Gmail ID**.
