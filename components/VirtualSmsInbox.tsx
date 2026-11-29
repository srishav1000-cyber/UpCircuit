'use client';
import { useEffect, useState } from 'react';
import { OTP_TTL_MS, VIRTUAL_SMS_EVENT, fillOtp, smsText, type VirtualSms } from '@/lib/virtualSms';
import { maskPhone } from '@/lib/auth';

/** Floating "Virtual SMS Inbox": appears on top of everything when a free virtual OTP is issued (no paid SMS gateway attached). */
export function VirtualSmsInbox() {
  const [msg, setMsg] = useState<VirtualSms | null>(null);
  const [left, setLeft] = useState(0);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const on = (e: Event) => { setMsg((e as CustomEvent<VirtualSms>).detail); setCopied(false); };
    window.addEventListener(VIRTUAL_SMS_EVENT, on);
    return () => window.removeEventListener(VIRTUAL_SMS_EVENT, on);
  }, []);
  useEffect(() => {
    if (!msg) return;
    const tick = () => { const l = Math.max(0, Math.round((msg.expiresAt - Date.now()) / 1000)); setLeft(l); if (l <= 0) setMsg(null); };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [msg]);
  if (!msg) return null;
  const copy = async () => { try { await navigator.clipboard.writeText(msg.code); setCopied(true); } catch { /* clipboard blocked — Auto-fill still works */ } };
  return (
    <div role="status" aria-live="polite" data-testid="virtual-sms" className="fixed bottom-4 left-1/2 z-[9998] w-[min(92vw,360px)] -translate-x-1/2 rounded-xl border border-accent/50 bg-panel p-3 text-ink shadow-2xl shadow-black/50">
      <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wide text-muted">
        <span>📱 Virtual SMS Inbox · to {maskPhone(msg.phone)}</span>
        <button type="button" aria-label="Dismiss" onClick={() => setMsg(null)} className="rounded px-1 hover:bg-line">✕</button>
      </div>
      <div data-testid="virtual-sms-text" className="mt-1.5 rounded-lg bg-bg px-3 py-2 font-mono text-[15px] font-bold tracking-wide">{smsText(msg.code)}</div>
      <div className="mt-2 flex items-center gap-2">
        <button type="button" data-testid="virtual-sms-copy" onClick={() => void copy()} className="rounded-md border border-line px-2.5 py-1 text-[12px] font-semibold hover:bg-line">{copied ? 'Copied ✓' : 'Copy'}</button>
        <button type="button" data-testid="virtual-sms-fill" onClick={() => { fillOtp(msg.code); void copy(); }} className="rounded-md bg-accent px-2.5 py-1 text-[12px] font-bold text-black">Auto-fill</button>
        <span className="ml-auto text-[10px] text-muted">expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')} / {OTP_TTL_MS / 60000} min</span>
      </div>
      <p className="mt-1.5 text-[10px] text-muted">Free demo inbox — no SMS was sent. It does not verify that you own this number.</p>
    </div>
  );
}
