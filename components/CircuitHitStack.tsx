'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowDown, ArrowUp, Bell, BellOff, X } from 'lucide-react';
import { dismissFresh, getFresh, OPEN_HIT_LOG_EVENT, subscribeHits } from '@/lib/circuitBus';
import { istStamp, PROVENANCE_LABEL } from '@/lib/circuitHits';
import { playChime, soundFor } from '@/lib/audioAlerts';
import { getNotify } from '@/lib/notifyStore';

const TTL_MS = 12_000;
const MUTE_KEY = 'upcircuit:hitstack-chime';
const inr = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Root-mounted, always-on-top stack of circuit-hit cards (all tabs, Settings included). */
export function CircuitHitStack() {
  const fresh = useSyncExternalStore(subscribeHits, getFresh, getFresh);
  const router = useRouter();
  const path = usePathname();
  const [chime, setChime] = useState(false);
  const chimed = useRef(new Set<string>());
  useEffect(() => { try { setChime(localStorage.getItem(MUTE_KEY) === '1'); } catch { /* storage blocked */ } }, []);
  useEffect(() => {
    const timers = fresh.map((h) => setTimeout(() => dismissFresh(h.key), TTL_MS));
    return () => timers.forEach(clearTimeout);
  }, [fresh]);
  useEffect(() => {
    if (!chime) return;
    const n = getNotify();
    for (const h of fresh) if (!chimed.current.has(h.key)) { chimed.current.add(h.key); playChime(soundFor(h.dir, n.sound), n.volume); break; }
  }, [fresh, chime]);
  const toggle = () => { const v = !chime; setChime(v); try { localStorage.setItem(MUTE_KEY, v ? '1' : '0'); } catch { /* ignore */ } };
  const viewLog = () => {
    if (path === '/') window.dispatchEvent(new Event(OPEN_HIT_LOG_EVENT));
    else router.push('/?hitlog=1');
  };
  if (!fresh.length) return null;
  const shown = fresh.slice(0, 4);
  return (
    <div className="pointer-events-none fixed right-3 top-3 z-[9999] flex w-[min(22rem,calc(100vw-1.5rem))] flex-col gap-2" data-testid="hit-stack" role="region" aria-label="Circuit hit alerts">
      {shown.map((h) => {
        const up = h.dir === 'upper';
        const col = up ? 'rgb(var(--c-up, 34 197 94))' : 'rgb(var(--c-down, 239 68 68))';
        return (
          <div key={h.key} data-testid="hit-card" className="pointer-events-auto rounded-xl border bg-panel p-3 text-ink shadow-2xl" style={{ borderColor: col }}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5 text-[11px] font-bold tracking-wide" style={{ color: col }}>
                  {up ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
                  <span>{up ? '▲ UPPER CIRCUIT' : '▼ LOWER CIRCUIT'}</span>
                  <span className="rounded bg-line/60 px-1 text-[10px] text-muted">{h.band}%</span>
                </div>
                <div className="mt-0.5 text-[15px] font-semibold">{h.symbol}</div>
              </div>
              <div className="flex items-center gap-1">
                <button type="button" onClick={toggle} aria-label={chime ? 'Mute hit chime' : 'Enable hit chime'} title={chime ? 'Chime on' : 'Chime off'} className="rounded p-1 text-muted hover:text-ink">{chime ? <Bell size={13} /> : <BellOff size={13} />}</button>
                <button type="button" onClick={() => dismissFresh(h.key)} aria-label="Dismiss" className="rounded p-1 text-muted hover:text-ink"><X size={13} /></button>
              </div>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px]">
              <dt className="text-muted">LTP</dt><dd className="num text-right font-medium">{inr(h.ltp)}</dd>
              <dt className="text-muted">Circuit price</dt><dd className="num text-right font-medium">{inr(h.limit)}</dd>
              <dt className="text-muted">Move</dt><dd className="num text-right font-medium">{h.pct >= 0 ? '+' : ''}{h.pct.toFixed(2)}%</dd>
              <dt className="text-muted">Hit at</dt><dd className="num text-right">{istStamp(h.at)}</dd>
            </dl>
            <div className="mt-2 flex items-center justify-between">
              <span className="rounded border border-line px-1.5 py-0.5 text-[9px] font-semibold tracking-wider text-muted">{PROVENANCE_LABEL[h.provenance]}</span>
              <button type="button" onClick={viewLog} data-testid="hit-view-log" className="rounded-md bg-accent px-2 py-1 text-[11px] font-semibold text-white">View Hit Log</button>
            </div>
          </div>
        );
      })}
      {fresh.length > shown.length && <div className="pointer-events-auto self-end rounded bg-panel px-2 py-0.5 text-[10px] text-muted">+{fresh.length - shown.length} more</div>}
    </div>
  );
}
