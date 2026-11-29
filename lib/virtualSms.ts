// Free "Virtual SMS Inbox": when no paid SMS gateway / DLT sender is attached (GoTrue answers "Unsupported phone provider") or the app runs
// in demo / offline mode, the OTP is generated and checked in the browser and shown in an on-screen inbox. It proves the flow end to end for a
// demo; it does NOT prove that the person owns the phone number — the UI says so.
export const OTP_TTL_MS = 5 * 60_000;
export const MAX_ATTEMPTS = 5;
export const VIRTUAL_SMS_EVENT = 'upcircuit:virtual-sms';
export const VIRTUAL_SMS_FILL_EVENT = 'upcircuit:virtual-sms-fill';

export interface VirtualSms { phone: string; code: string; expiresAt: number; purpose: 'signin' | 'link' }
interface Pending { code: string; expiresAt: number; attempts: number }
const pending = new Map<string, Pending>();

/** GoTrue / gateway errors that mean "no SMS provider is configured" */
export const isUnsupportedPhoneError = (msg: string | undefined | null): boolean => /unsupported phone provider|phone provider|sms provider|sms.*(not (enabled|configured|supported)|disabled)|provider.*(not (enabled|configured))/i.test(msg ?? '');

/** 6 digits, leading zeros allowed; `rand` is injectable for tests */
export function generateOtp(rand: () => number = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32): string {
  return String(Math.floor(rand() * 1_000_000)).padStart(6, '0');
}

export function issueVirtualOtp(phone: string, now = Date.now(), rand?: () => number): VirtualSms & { purpose: 'signin' } {
  const code = generateOtp(rand);
  pending.set(phone, { code, expiresAt: now + OTP_TTL_MS, attempts: 0 });
  return { phone, code, expiresAt: now + OTP_TTL_MS, purpose: 'signin' };
}

export const hasVirtualOtp = (phone: string, now = Date.now()): boolean => { const p = pending.get(phone); return !!p && p.expiresAt > now; };

export type VirtualVerify = { ok: true } | { ok: false; reason: 'none' | 'expired' | 'wrong' | 'locked'; error: string };
export function verifyVirtualOtp(phone: string, code: string, now = Date.now()): VirtualVerify {
  const p = pending.get(phone);
  if (!p) return { ok: false, reason: 'none', error: 'No code was requested for this number — tap Send code first.' };
  if (p.expiresAt <= now) { pending.delete(phone); return { ok: false, reason: 'expired', error: 'That code expired (5-minute limit). Request a new one.' }; }
  if (p.attempts >= MAX_ATTEMPTS) { pending.delete(phone); return { ok: false, reason: 'locked', error: 'Too many wrong attempts. Request a new code.' }; }
  if (code !== p.code) { p.attempts++; return { ok: false, reason: 'wrong', error: `Incorrect code (${MAX_ATTEMPTS - p.attempts} attempt${MAX_ATTEMPTS - p.attempts === 1 ? '' : 's'} left).` }; }
  pending.delete(phone); // single use
  return { ok: true };
}

export const clearVirtualOtps = () => pending.clear();
export const smsText = (code: string) => `UpCircuit OTP: ${code}`;

/** show the inbox card (browser only) */
export function emitVirtualSms(sms: VirtualSms): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<VirtualSms>(VIRTUAL_SMS_EVENT, { detail: sms }));
}
/** ask any open OtpInput to fill itself */
export function fillOtp(code: string): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<string>(VIRTUAL_SMS_FILL_EVENT, { detail: code }));
}

/** local override: a virtually-linked number for a signed-in cloud user (the server was never told about it) */
export const virtualPhoneKey = (uid: string) => `upcircuit:virtual-phone:${uid}`;
