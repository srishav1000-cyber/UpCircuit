'use client';

import { useMemo, useState } from 'react';
import { buildIndex, searchInstruments } from '@/lib/fuzzy';
import { getHitLog } from '@/lib/circuitBus';
import { PRESETS, resolveShortForm, suggestSymbols } from '@/lib/symbolAliases';
import { apiFetch } from '@/lib/authBus';
import { backtest, type BtResult } from '@/lib/backtest';
import type { Candle, Instrument } from '@/lib/types';

const pct = (x: number | null) => (x === null ? 'N/A' : `${(x * 100).toFixed(1)}%`);

/** Runs the circuit-proximity rule over real daily history (1 year, Yahoo via /api/bars) for the symbols you give it — never over synthetic data. */
const MAX_TAGS = 40;

export function PredictionBacktest({ defaultSymbols, instruments }: { defaultSymbols: string[]; instruments?: Instrument[] }) {
  const [tags, setTags] = useState<string[]>(() => defaultSymbols.slice(0, MAX_TAGS));
  const [q, setQ] = useState('');
  const [act, setAct] = useState(0);
  const [note, setNote] = useState('');
  const index = useMemo(() => (instruments?.length ? buildIndex(instruments) : null), [instruments]);
  const byTicker = useMemo(() => new Map((instruments ?? []).map((i) => [i.symbol, i.name])), [instruments]);
  const has = (x: string) => !instruments?.length || byTicker.has(x);
  const sugg = useMemo(() => suggestSymbols(q, (x, n) => (index ? searchInstruments(index, x, n).map((r) => ({ symbol: r.symbol, name: r.name })) : []), (x) => byTicker.get(x), has, 8).filter((x) => !tags.includes(x.symbol)), [q, index, byTicker, tags]); // eslint-disable-line react-hooks/exhaustive-deps
  const addTags = (xs: string[]) => setTags((t) => [...new Set([...t, ...xs])].slice(0, MAX_TAGS));
  const commit = (raw: string) => {
    const word = raw.trim();
    if (!word) return;
    const alias = resolveShortForm(word, has);
    if (alias.length) addTags(alias);
    else if (/^[A-Za-z0-9&._-]{1,24}$/.test(word)) addTags([word.toUpperCase()]);
    setQ('');
  };
  const applyPreset = (id: string) => {
    const pr = PRESETS.find((x) => x.id === id);
    if (!pr) return;
    if (id === 'circuit-movers') {
      const syms = [...new Set(getHitLog().filter((h) => h.provenance !== 'simulator' && h.provenance !== 'demo').map((h) => h.symbol))];
      if (!syms.length) { setNote('No stock is in the Circuit Hit Log yet — nothing to load.'); return; }
      setNote(`${syms.length} stock(s) from the Circuit Hit Log.`); addTags(syms); return;
    }
    const ok = pr.symbols.filter(has);
    setNote(ok.length < pr.symbols.length ? `${pr.symbols.length - ok.length} ticker(s) not in the loaded universe were skipped.` : '');
    addTags(ok);
  };
  const text = tags.join(',');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [res, setRes] = useState<{ r: BtResult; missing: string[] } | null>(null);
  async function run() {
    const syms = [...new Set(text.split(/[\s,]+/).map((s) => s.toUpperCase()).filter((s) => /^[A-Z0-9&._-]{1,24}$/.test(s)))].slice(0, 40);
    if (!syms.length) return;
    setBusy(true); setRes(null);
    const series: Record<string, Candle[]> = {}; const missing: string[] = []; let done = 0;
    const queue = [...syms];
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (queue.length) {
        const s = queue.shift() as string;
        try {
          const r = await apiFetch(`/api/bars/${encodeURIComponent(s)}?tf=1Y`); const j = (await r.json()) as { ok?: boolean; bars?: Candle[] };
          if (j.ok && j.bars && j.bars.length > 30) series[s] = j.bars; else missing.push(s);
        } catch { missing.push(s); }
        setProgress(`${++done}/${syms.length} symbols`);
      }
    }));
    setRes({ r: backtest(series), missing }); setBusy(false); setProgress('');
  }
  return (
    <section data-testid="backtest" aria-label="Prediction back-test">
      <p className="mb-2 text-[11px] text-muted">How often did a stock that closed within 1.5 % of its (inferred) 5 / 10 / 20 % band touch the same band again the next day, versus the unconditional rate? Uses real daily bars; no parameters are fitted.</p>
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-[240px] flex-1">
          <div className="flex min-h-9 flex-wrap items-center gap-1 rounded-md border border-line px-1.5 py-1 focus-within:border-accent" data-testid="bt-tags">
            {tags.map((t) => <span key={t} data-testid="bt-tag" className="inline-flex items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5 text-[12px] font-semibold text-ink">{t}<button type="button" aria-label={`Remove ${t}`} onClick={() => setTags((x) => x.filter((y) => y !== t))} className="text-muted hover:text-ink">×</button></span>)}
            <input value={q} onChange={(e) => { setQ(e.target.value); setAct(0); }} placeholder={tags.length ? 'Add…' : 'Type RIL, SBI, TATA, a ticker or company…'} aria-label="Add symbols — ticker, company name or short form" data-testid="bt-symbols" autoComplete="off" role="combobox" aria-controls="bt-suggest-list" aria-expanded={sugg.length > 0}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setAct((a) => Math.min(a + 1, sugg.length - 1)); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); setAct((a) => Math.max(a - 1, 0)); }
                else if (e.key === 'Enter' || e.key === ',' || e.key === ' ') { e.preventDefault(); if (e.key === 'Enter' && sugg[act]) { addTags([sugg[act].symbol]); setQ(''); } else commit(q); }
                else if (e.key === 'Backspace' && !q) setTags((x) => x.slice(0, -1));
              }}
              className="min-w-[8rem] flex-1 bg-transparent px-1 text-[13px] text-ink outline-none placeholder:text-muted" />
          </div>
          {q.trim() && sugg.length > 0 && (
            <ul id="bt-suggest-list" role="listbox" data-testid="bt-suggest" className="absolute left-0 top-full z-30 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-line bg-panel py-1 shadow-2xl">
              {sugg.map((r, i) => <li key={r.symbol} role="option" aria-selected={i === act}><button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { addTags([r.symbol]); setQ(''); }} className={`flex w-full items-baseline gap-2 px-3 py-1.5 text-left text-[12px] ${i === act ? 'bg-line/60' : ''}`}><b className="text-ink">{r.symbol}</b>{r.via && <span className="rounded bg-accent/20 px-1 text-[9px] text-accent">short form</span>}<span className="min-w-0 truncate text-[11px] text-muted">{r.name}</span></button></li>)}
            </ul>
          )}
        </div>
        <button onClick={() => void run()} disabled={busy} data-testid="bt-run" className="h-9 rounded-md bg-accent px-4 text-[13px] font-bold text-white disabled:opacity-50">{busy ? `Running… ${progress}` : 'Run back-test'}</button>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-1.5" data-testid="bt-presets">
        <span className="text-[11px] text-muted">Presets:</span>
        {PRESETS.map((p) => <button key={p.id} type="button" onClick={() => applyPreset(p.id)} data-testid={`bt-preset-${p.id}`} className="rounded-full border border-line px-2.5 py-0.5 text-[11px] font-semibold text-ink hover:border-accent">{p.label}</button>)}
        {tags.length > 0 && <button type="button" onClick={() => setTags([])} className="text-[11px] text-muted underline">Clear</button>}
        {note && <span role="status" className="text-[11px] text-muted">{note}</span>}
      </div>
      {res && (
        <div data-testid="bt-result">
          <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-5 text-[12px]">
            {[['Stocks', String(res.r.symbols)], ['Stock-days', res.r.days.toLocaleString('en-IN')], ['Signals', String(res.r.signals)], ['Precision', pct(res.r.precision)], ['Lift vs baseline', res.r.lift === null ? 'N/A' : `${res.r.lift.toFixed(1)}×`]].map(([k, v]) => <div key={k} className="rounded-lg border border-line bg-panel px-3 py-2"><div className="text-[10px] uppercase tracking-wide text-muted">{k}</div><div className="num text-base font-bold text-ink">{v}</div></div>)}
          </div>
          {!res.r.enough && <p role="note" data-testid="bt-thin" className="mb-2 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-[12px] text-warn">Only {res.r.signals} signals — too few to say anything reliable (need ≥ 30). Add more, more volatile stocks (small / mid caps).</p>}
          <table className="w-full text-left text-[12px]"><thead className="text-[11px] uppercase tracking-wide text-muted"><tr>{['Band', 'Signals', 'Next-day touch', 'Locked at close', 'Precision', 'Baseline', 'Lift'].map((h) => <th key={h} className="py-1 pr-3 font-semibold">{h}</th>)}</tr></thead>
            <tbody>{res.r.byBand.map((b) => <tr key={b.band} className="border-t border-line"><td className="py-1 pr-3 font-semibold text-ink">{b.band}%</td><td className="num pr-3">{b.signals}</td><td className="num pr-3">{b.hits}</td><td className="num pr-3">{b.locks}</td><td className="num pr-3">{pct(b.precision)}</td><td className="num pr-3 text-muted">{pct(b.baseline)}</td><td className="num pr-3">{b.lift === null ? 'N/A' : `${b.lift.toFixed(1)}×`}</td></tr>)}</tbody></table>
          {res.missing.length > 0 && <p className="mt-2 text-[11px] text-muted">No history for: {res.missing.join(', ')}</p>}
          <p className="mt-2 text-[10px] text-muted">Caveats: daily bars hide intraday proximity; a stock’s true band (2/5/10/20 %) is inferred from its move; “touch” is not a halt; one year of history is a small sample and survivorship applies to the symbols you choose.</p>
        </div>
      )}
    </section>
  );
}
