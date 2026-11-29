'use client';
import { CONFIRM_PARAMS } from '@/lib/heuristicFlags';

const FILES: [string, string][] = [
  ['lib/heuristicFlags.ts', 'single-rule flags (spoof wall, flicker, …) + the ≥ 2-of-3 confirmation (confirmFlag)'],
  ['lib/depthImbalance.ts', 'OBI_λ (depth-weighted imbalance) and ΔOFI (Cont–Kukanov–Stoikov 2014)'],
  ['lib/volumeBaseline.ts', 'R(t): 15-min traded volume ÷ intraday-profile expectation'],
  ['lib/analytics/slippage.ts', 'book-walk slippage estimate and the near-circuit proximity threshold'],
  ['daemon/index.ts', 'server-side worker that evaluates alert rules and delivers notifications'],
];

/** Collapsible "how does this work" card for Compliance → Alert rules: the exact rules, constants and source files behind the flags. */
export function CircuitLogicCard() {
  const P = CONFIRM_PARAMS;
  return (
    <details data-testid="circuit-logic-card" className="rounded-xl border border-line bg-panel p-3 text-[12px] text-ink">
      <summary className="cursor-pointer text-[13px] font-bold">Circuit Breaker &amp; Anomaly Detection Logic</summary>
      <div className="mt-2 space-y-3 leading-relaxed">
        <section>
          <h4 className="font-semibold">1 · NSE circuit bands</h4>
          <p className="text-muted">Each stock has a daily price band of <b className="text-ink">2%, 5%, 10% or 20%</b> of the previous close. Upper limit = prevClose × (1 + band), lower limit = prevClose × (1 − band), rounded to the ₹0.05 tick. Trading halts at the limit; “near circuit” means within 1.5 percentage points of it. Where the feed does not carry a stock’s band it is shown as N/A, never guessed.</p>
        </section>
        <section>
          <h4 className="font-semibold">2 · ≥ 2-of-3 confirmation</h4>
          <p className="text-muted">A single-rule flag is only a pattern in resting orders (<i>Baseline Flag</i>). It becomes <i>Multi-Signal Confirmed</i> when at least <b className="text-ink">{P.MIN_SIGNALS}</b> independent readings agree, all computed from data available at that moment:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">
            <li><b className="text-ink">OBI<sub>λ</sub></b>: |Σwᵢ·bidᵢ − Σwᵢ·askᵢ| ÷ (Σwᵢ·bidᵢ + Σwᵢ·askᵢ) ≥ {P.OBI_MIN}, wᵢ = e<sup>−{P.LAMBDA}(i−1)</sup> over the top 5 levels.</li>
            <li><b className="text-ink">R(t)</b>: last-15-min volume ÷ expected volume ≥ {P.SURGE_MIN}×.</li>
            <li><b className="text-ink">Spread widening</b>: spread ≥ {P.SPREAD_MULT}× its rolling median ({P.SPREAD_WINDOW} snapshots, ≥ {P.SPREAD_MIN_SAMPLES} needed).</li>
          </ul>
          <p className="mt-1 text-muted"><b className="text-ink">ΔOFI</b> = eₙ = 1{'{'}Pb≥Pb′{'}'}·qb − 1{'{'}Pb≤Pb′{'}'}·qb′ − 1{'{'}Pa≤Pa′{'}'}·qa + 1{'{'}Pa≥Pa′{'}'}·qa′ between consecutive book snapshots is shown on the Depth-imbalance gauge as a companion reading of order-flow <i>change</i>; it does <u>not</u> yet count toward the confirmation. A reading that cannot be computed is N/A and cannot confirm.</p>
        </section>
        <section>
          <h4 className="font-semibold">3 · Source files</h4>
          <ul className="space-y-0.5 text-muted">{FILES.map(([f, d]) => <li key={f}><code className="rounded bg-line px-1 text-ink">{f}</code> — {d}</li>)}</ul>
        </section>
        <p className="text-[11px] text-muted">Heuristics of resting orders and volume — evidence of “unusual”, never proof of manipulation.</p>
      </div>
    </details>
  );
}
