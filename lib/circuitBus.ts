// Module-level hit log shared by the page scanner, the Navbar popover, the Surveillance card and the root-mounted alert stack.
import { hitKey, type HitEntry } from './circuitHits';

const CAP = 500;
let log: HitEntry[] = [];
let fresh: HitEntry[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** add hits not already logged (dedupe by key); returns the ones that were new */
export function publishHits(hits: HitEntry[]): HitEntry[] {
  const seen = new Set(log.map((h) => h.key));
  const added: HitEntry[] = [];
  for (const h of hits) if (!seen.has(h.key)) { seen.add(h.key); added.push(h); }
  if (!added.length) return [];
  log = [...added, ...log].slice(0, CAP);
  fresh = [...added, ...fresh].slice(0, 20);
  emit();
  return added;
}
export const getHitLog = () => log;
export const getFresh = () => fresh;
export const dismissFresh = (key: string) => { fresh = fresh.filter((h) => h.key !== key); emit(); };
export const clearHitLog = () => { log = []; fresh = []; emit(); };
export function subscribeHits(f: () => void) { subs.add(f); return () => { subs.delete(f); }; }
export { hitKey };
export const OPEN_HIT_LOG_EVENT = 'upcircuit:open-hit-log';
