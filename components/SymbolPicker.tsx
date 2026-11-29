'use client';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { buildIndex, searchInstruments } from '@/lib/fuzzy';
import type { Instrument } from '@/lib/types';

/**
 * Searchable stock autocomplete over the whole instrument master (NSE + BSE, ≈8,138 rows): type a symbol or company name, pick with the
 * mouse or ↑ ↓ Enter. `onSelect` fires immediately on a pick, so the caller can load + relabel in the same step.
 */
export function SymbolPicker({ instruments, value, onSelect, testId = 'symbol-picker', className = '' }: { instruments: Instrument[]; value: string; onSelect: (symbol: string) => void; testId?: string; className?: string }) {
  const index = useMemo(() => buildIndex(instruments), [instruments]);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const listId = useId();
  const results = useMemo(() => (q.trim() ? searchInstruments(index, q, 8) : []), [index, q]);
  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) { setOpen(false); setQ(''); } };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  const pick = (i: Instrument) => { onSelect(i.symbol); setQ(''); setOpen(false); };
  return (
    <div ref={wrap} className={`relative inline-block ${className}`}>
      <input
        data-testid={testId} role="combobox" aria-expanded={open && results.length > 0} aria-controls={listId} aria-autocomplete="list" autoComplete="off" spellCheck={false}
        value={open ? q : value} placeholder={`Search ${instruments.length.toLocaleString('en-IN')} stocks…`}
        onFocus={(e) => { setOpen(true); setQ(''); e.currentTarget.select(); }}
        onChange={(e) => { setOpen(true); setQ(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, results.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter') { e.preventDefault(); const r = results[active]; if (r) pick(r); else if (/^[A-Za-z0-9&._-]{1,24}$/.test(q.trim())) { onSelect(q.trim().toUpperCase()); setQ(''); setOpen(false); } }
          else if (e.key === 'Escape') { setOpen(false); setQ(''); (e.target as HTMLInputElement).blur(); }
        }}
        className="w-44 rounded border border-ink/15 bg-ink/[0.06] px-2 py-1 text-[12px] text-ink outline-none placeholder:text-muted focus:border-accent"
      />
      {open && results.length > 0 && (
        <ul id={listId} role="listbox" data-testid={`${testId}-list`} className="absolute left-0 top-full z-50 mt-1 max-h-64 w-72 max-w-[85vw] overflow-auto rounded-md border border-line bg-panel py-1 text-[12px] shadow-2xl shadow-black/40">
          {results.map((r, i) => (
            <li key={`${r.exch ?? ''}:${r.symbol}`} role="option" aria-selected={i === active} data-testid="symbol-option" onMouseDown={(e) => { e.preventDefault(); pick(r); }} onMouseEnter={() => setActive(i)}
              className={`flex cursor-pointer items-baseline justify-between gap-2 px-3 py-1.5 ${i === active ? 'bg-accent/15 text-ink' : 'text-ink hover:bg-line'}`}>
              <b>{r.symbol}</b><span className="truncate text-[11px] text-muted">{r.name}{r.exch ? ` · ${r.exch}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
