// Supabase `user_profiles` persistence (supabase/migrations/20261129_user_profiles.sql). Pure helpers + REST calls over an injected fetch (unit-tested).
import { cleanFullName } from './auth';

export interface UserProfileRow {
  id: string;
  full_name: string;
  email: string;
  gmail_id: string | null;
  phone: string | null;
  phone_verified: boolean;
  watchlist: string[];
  updated_at: string;
}

export interface ProfilePatch { fullName?: string; email?: string; gmailId?: string | null; phone?: string | null; phoneVerified?: boolean; watchlist?: string[] }

const GMAIL_RE = /^[a-z0-9](?:[a-z0-9.+_-]{0,62}[a-z0-9])?@(?:gmail|googlemail)\.com$/i;
export const isGmail = (s: string) => GMAIL_RE.test(s.trim());
export const validateGmail = (s: string): string | null => (isGmail(s) ? null : 'Enter a valid Gmail address (name@gmail.com).');
const E164 = /^\+[1-9]\d{7,14}$/;
export const isE164 = (s: string) => E164.test(s.trim());

/** the row written to user_profiles: only fields present in the patch are sent (so a partial save never blanks the others) */
export function buildProfilePayload(userId: string, patch: ProfilePatch, now = new Date()): Partial<UserProfileRow> & { id: string; updated_at: string } {
  const row: Partial<UserProfileRow> & { id: string; updated_at: string } = { id: userId, updated_at: now.toISOString() };
  if (patch.fullName !== undefined) row.full_name = cleanFullName(patch.fullName);
  if (patch.email !== undefined) row.email = patch.email.trim().toLowerCase();
  if (patch.gmailId !== undefined) row.gmail_id = patch.gmailId ? patch.gmailId.trim().toLowerCase() : null;
  if (patch.phone !== undefined) row.phone = patch.phone ? patch.phone.trim() : null;
  if (patch.phoneVerified !== undefined) row.phone_verified = patch.phoneVerified;
  if (patch.watchlist !== undefined) row.watchlist = [...new Set(patch.watchlist.map((s) => s.trim().toUpperCase()).filter(Boolean))].slice(0, 500);
  return row;
}

/** first-time login = signed in, not a guest, and no saved full name yet */
export const needsOnboarding = (u: { id: string; name?: string } | null | undefined): boolean => !!u && u.id !== 'guest' && cleanFullName(u.name ?? '').length === 0;

type F = typeof fetch;
const hdr = (key: string, token: string) => ({ apikey: key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });

export async function saveUserProfile(base: string, anonKey: string, token: string, row: ReturnType<typeof buildProfilePayload>, f: F = (...a) => fetch(...a)): Promise<{ ok: boolean; status: number }> {
  const r = await f(`${base.replace(/\/+$/, '')}/rest/v1/user_profiles?on_conflict=id`, { method: 'POST', headers: { ...hdr(anonKey, token), Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify([row]), signal: AbortSignal.timeout(10_000) }).catch(() => null);
  return { ok: !!r && r.ok, status: r?.status ?? 0 };
}

export async function loadUserProfile(base: string, anonKey: string, token: string, userId: string, f: F = (...a) => fetch(...a)): Promise<UserProfileRow | null> {
  const r = await f(`${base.replace(/\/+$/, '')}/rest/v1/user_profiles?id=eq.${encodeURIComponent(userId)}&select=*`, { headers: hdr(anonKey, token), signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!r || !r.ok) return null;
  return ((await r.json().catch(() => [])) as UserProfileRow[])[0] ?? null;
}

/** browser-only (demo / virtual) accounts keep the same fields in localStorage */
export const localProfileKey = (userId: string) => `upcircuit:user-profile:${userId}`;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const isEmail = (s: string) => EMAIL_RE.test(s.trim());
/** accounts created by the free virtual-SMS sign-in carry a placeholder address that is not a real inbox */
export const hasRealEmail = (email?: string) => !!email && !/@mobile\.virtual$/i.test(email);

/** which optional onboarding fields to ask, from how the user signed in: Mobile OTP → ask e-mail/Gmail only; E-mail / Google → ask mobile only */
export function onboardingFields(u: { email?: string; phone?: string; phoneVerified?: boolean } | null | undefined): { mobile: boolean; email: boolean } {
  const phone = !!u?.phone && u.phoneVerified !== false;
  const email = hasRealEmail(u?.email);
  if (email) return { mobile: !phone, email: false };
  if (phone) return { mobile: false, email: true };
  return { mobile: true, email: true };
}
