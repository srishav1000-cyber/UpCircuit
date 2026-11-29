'use client';

import { emitVirtualSms, hasVirtualOtp, isUnsupportedPhoneError, issueVirtualOtp, verifyVirtualOtp, virtualPhoneKey } from '@/lib/virtualSms';
import { purgeUserCache } from '@/lib/signOutClean';
import { clearAck } from '@/lib/disclosure';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cleanFullName, type AuthBackend, type AuthResult, type PlanId, type Role, type User } from '@/lib/auth';
import { createLocalBackend, pickBackend } from '@/lib/authBackends';
import { appUrl } from '@/lib/appUrl';
import { PKCE_COOKIE, PKCE_TTL_SEC } from '@/lib/pkce';
import { NEXT_COOKIE } from '@/lib/oauthCallback';
import { setScope } from '@/lib/scope';

interface Ctx {
  user: User | null;
  /** session restore finished */
  ready: boolean;
  /** false → NEXT_PUBLIC_AUTH_REQUIRED=false: the app opens without login (full access, shared storage) */
  required: boolean;
  backend: 'local' | 'supabase';
  signUp: (i: { email: string; password: string; role: Role; plan: PlanId; fullName?: string }) => Promise<AuthResult>;
  /** Supabase: e-mail a recovery link (lands on /reset-password) */
  resetPassword: (email: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  signIn: (email: string, password: string) => Promise<AuthResult>;
  signOut: () => Promise<void>;
  /** delete the signed-in (test) account: Supabase → POST /api/account/delete, demo → forget the local record; then purge its local cache and sign out */
  deleteAccount: () => Promise<{ ok: true } | { ok: false; error: string }>;
  /** fresh Supabase access token for server calls (null on demo accounts) */
  getToken: () => Promise<string | null>;
  /** Supabase: redirect to Google (PKCE). Resolves only with an error — on success the page navigates away. */
  signInWithGoogle: (next?: string) => Promise<{ ok: false; error: string }>;
  /** Supabase: text a 6-digit code to an E.164 number (`data` seeds role/plan for a brand-new account) */
  sendOtp: (phone: string, data?: { role: Role; plan: PlanId }) => Promise<{ ok: true } | { ok: false; error: string }>;
  verifyOtp: (phone: string, code: string) => Promise<AuthResult>;
  /** Settings → bind a mobile number to the signed-in account: send the code … */
  sendPhoneLink: (phone: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** … then confirm it (updates `user.phone` / `user.phoneVerified`) */
  confirmPhoneLink: (phone: string, code: string) => Promise<AuthResult>;
  /** Settings → link a Google identity to this account (redirects; resolves only with an error) */
  linkGoogle: (next?: string) => Promise<{ ok: false; error: string }>;
  /** persist name / Gmail / mobile / watchlist to `user_profiles` (Supabase) or this browser (demo accounts); updates `user` immediately */
  saveProfile: (patch: ProfilePatch) => Promise<{ ok: true; synced: boolean } | { ok: false; error: string }>;
  /** change primary role and/or plan; resolves with the outcome so the UI can show a refusal */
  update: (patch: { role?: Role; plan?: PlanId }) => Promise<AuthResult>;
}

export const AuthCtx = createContext<Ctx | null>(null);
import { buildProfilePayload, hasRealEmail, loadUserProfile, localProfileKey, saveUserProfile, type ProfilePatch } from '@/lib/userProfile';

const REQUIRED = process.env.NEXT_PUBLIC_AUTH_REQUIRED !== 'false';
const GUEST: User = { id: 'guest', email: 'guest@local', role: 'retail', plan: 'full' };

export function AuthProvider({ children }: { children: ReactNode }) {
  const be = useRef<AuthBackend | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const userRef = useRef<User | null>(null);
  userRef.current = user;

  const virtualData = useRef<{ role: Role; plan: PlanId } | undefined>(undefined);
  const put = useCallback((u: User | null) => {
    if (u && u.id !== 'guest' && !u.phone) {
      try { const vp = localStorage.getItem(virtualPhoneKey(u.id)); if (vp) u = { ...u, phone: vp, phoneVerified: true, phoneVirtual: true }; } catch { /* storage blocked */ }
    }
    setScope(u && u.id !== 'guest' ? u.id : null); // before state commits → hooks of the remounted terminal see the right namespace
    setUser(u);
  }, []);

  useEffect(() => {
    let alive = true;
    try {
      be.current = pickBackend();
    } catch {
      be.current = null; // storage blocked
    }
    (async () => {
      let u = (await be.current?.restore().catch(() => null)) ?? null;
      if (!u && be.current && be.current.kind !== 'local') {
        // a Virtual-SMS account lives in the browser-only backend even when Supabase is configured
        try {
          const lb = createLocalBackend(localStorage);
          const lu = await lb.restore();
          if (lu?.email.endsWith('@mobile.virtual')) { be.current = lb; u = lu; }
        } catch { /* storage blocked */ }
      }
      if (!alive) return;
      put(u ?? (REQUIRED ? null : GUEST));
      setReady(true);
      void hydrate(u);
    })();
    return () => {
      alive = false;
    };
  }, [put]);

  const sbEnv = () => {
    const base = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    return base && key && be.current?.kind === 'supabase' ? { base, key } : null;
  };
  /** merge the saved profile (Supabase user_profiles, or localStorage for demo accounts) into the session user */
  const hydrate = useCallback(async (u: User | null) => {
    if (!u || u.id === 'guest') return;
    try {
      const env = sbEnv();
      const token = env ? await be.current?.accessToken().catch(() => null) : null;
      if (env && token) {
        const row = await loadUserProfile(env.base, env.key, token, u.id);
        if (!row) {
          // first sight of this account: seed the row from what we already know (name stays empty → the onboarding modal asks)
          void saveUserProfile(env.base, env.key, token, buildProfilePayload(u.id, { fullName: u.name ?? '', email: u.email, phone: u.phone ?? null, phoneVerified: !!u.phoneVerified && !u.phoneVirtual }));
          return;
        }
        put({ ...u, ...(row.full_name ? { name: row.full_name } : {}), ...(row.gmail_id ? { gmail: row.gmail_id, gmailVerified: !!u.providers?.includes('google') } : {}), ...(row.phone && !u.phone ? { phone: row.phone, phoneVerified: row.phone_verified } : {}) });
        return;
      }
      const raw = localStorage.getItem(localProfileKey(u.id));
      if (raw) { const j = JSON.parse(raw) as { name?: string; gmail?: string }; put({ ...u, ...(j.name ? { name: j.name } : {}), ...(j.gmail ? { gmail: j.gmail } : {}) }); }
    } catch { /* offline / table missing: the account still works without the saved profile */ }
  }, [put]);
  const saveProfile = useCallback(async (patch: ProfilePatch): Promise<{ ok: true; synced: boolean } | { ok: false; error: string }> => {
    const u = userRef.current;
    if (!u || u.id === 'guest') return { ok: false, error: 'Sign in first.' };
    const next: User = { ...u, ...(patch.fullName !== undefined ? { name: cleanFullName(patch.fullName) } : {}), ...(patch.gmailId !== undefined ? { gmail: patch.gmailId ?? undefined, gmailVerified: false } : {}), ...(patch.phone !== undefined ? { phone: patch.phone ?? undefined } : {}), ...(patch.phoneVerified !== undefined ? { phoneVerified: patch.phoneVerified } : {}) };
    const watchOnly = Object.keys(patch).every((k) => k === 'watchlist');
    if (!watchOnly) put(next);
    try { if (!watchOnly) localStorage.setItem(localProfileKey(u.id), JSON.stringify({ name: next.name, gmail: next.gmail })); } catch { /* storage blocked */ }
    const env = sbEnv();
    if (!env) return { ok: true, synced: false };
    const token = await be.current?.accessToken().catch(() => null);
    if (!token) return { ok: true, synced: false };
    const r = await saveUserProfile(env.base, env.key, token, buildProfilePayload(u.id, { ...patch, email: patch.email ?? (hasRealEmail(u.email) ? u.email : undefined) }));
    return r.ok ? { ok: true, synced: true } : { ok: false, error: r.status === 404 ? 'The user_profiles table is missing — run supabase/migrations/20261129_user_profiles.sql.' : 'Saved on this device, but the cloud profile could not be updated.' };
  }, [put]);

  const need = (): AuthBackend => {
    if (!be.current) throw new Error('storage unavailable');
    return be.current;
  };
  const wrap = useCallback(
    async (fn: () => Promise<AuthResult>): Promise<AuthResult> => {
      try {
        const r = await fn();
        if (r.ok) { put(r.user); void hydrate(r.user); }
        return r;
      } catch {
        return { ok: false, error: 'Browser storage is unavailable — enable cookies / site data and retry.' };
      }
    },
    [put, hydrate],
  );

  const value = useMemo<Ctx>(
    () => ({
      user,
      ready,
      required: REQUIRED,
      backend: process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ? 'supabase' : 'local',
      signUp: (i) => wrap(() => need().signUp(i)),
      signIn: (e, p) => wrap(() => need().signIn(e, p)),
      resetPassword: async (email) => (be.current?.resetPassword ? be.current.resetPassword(email, appUrl('/reset-password')) : { ok: false as const, error: 'Password reset needs Supabase accounts — demo accounts live only in this browser.' }),
      signInWithGoogle: async (next) => {
        const b = be.current;
        if (!b?.startOAuth) return { ok: false as const, error: 'Google sign-in needs Supabase accounts — set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.' };
        const r = await b.startOAuth('google', appUrl('/auth/callback'));
        if (!r.ok) return r;
        const secure = location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `${PKCE_COOKIE}=${r.verifier}; Path=/auth; Max-Age=${PKCE_TTL_SEC}; SameSite=Lax${secure}`;
        document.cookie = `${NEXT_COOKIE}=${encodeURIComponent(next ?? '/')}; Path=/auth; Max-Age=${PKCE_TTL_SEC}; SameSite=Lax${secure}`;
        window.location.assign(r.url);
        return { ok: false as const, error: 'Redirecting to Google…' };
      },
      // No paid SMS gateway / DLT sender ("Unsupported phone provider"), demo accounts or offline → the free Virtual SMS Inbox (lib/virtualSms.ts)
      sendOtp: async (phone, data) => {
        const virtual = () => { virtualData.current = data; emitVirtualSms({ ...issueVirtualOtp(phone), purpose: 'signin' }); return { ok: true as const }; };
        if (!be.current?.sendOtp || (typeof navigator !== 'undefined' && navigator.onLine === false)) return virtual();
        const r = await be.current.sendOtp(phone, data).catch(() => ({ ok: false as const, error: 'Unsupported phone provider (network)' }));
        return !r.ok && isUnsupportedPhoneError(r.error) ? virtual() : r;
      },
      sendPhoneLink: async (phone) => {
        const virtual = () => { emitVirtualSms({ ...issueVirtualOtp(phone), purpose: 'link' }); return { ok: true as const }; };
        if (!be.current?.startPhoneLink || (typeof navigator !== 'undefined' && navigator.onLine === false)) return virtual();
        const r = await be.current.startPhoneLink(phone).catch(() => ({ ok: false as const, error: 'Unsupported phone provider (network)' }));
        return !r.ok && isUnsupportedPhoneError(r.error) ? virtual() : r;
      },
      confirmPhoneLink: (phone, code) =>
        wrap(async () => {
          if (hasVirtualOtp(phone)) {
            const v = verifyVirtualOtp(phone, code);
            if (!v.ok) return { ok: false as const, error: v.error };
            if (!user || user.id === 'guest') return { ok: false as const, error: 'Sign in first.' };
            try { localStorage.setItem(virtualPhoneKey(user.id), phone); } catch { /* storage blocked — the link lasts for this session */ }
            return { ok: true as const, user: { ...user, phone, phoneVerified: true, phoneVirtual: true } };
          }
          return be.current?.confirmPhoneLink ? be.current.confirmPhoneLink(phone, code) : { ok: false as const, error: 'Linking a mobile number needs a Supabase account.' };
        }).then((r) => { if (r.ok) void saveProfile({ phone, phoneVerified: true }); return r; }), // user_profiles.phone + phone_verified = true
      linkGoogle: async (next) => {
        const b = be.current;
        if (!b?.startGoogleLink) return { ok: false as const, error: 'Linking Google needs a Supabase account.' };
        const r = await b.startGoogleLink(appUrl('/auth/callback'));
        if (!r.ok) return r;
        const secure = location.protocol === 'https:' ? '; Secure' : '';
        document.cookie = `${PKCE_COOKIE}=${r.verifier}; Path=/auth; Max-Age=${PKCE_TTL_SEC}; SameSite=Lax${secure}`;
        document.cookie = `${NEXT_COOKIE}=${encodeURIComponent(next ?? '/')}; Path=/auth; Max-Age=${PKCE_TTL_SEC}; SameSite=Lax${secure}`;
        window.location.assign(r.url);
        return { ok: false as const, error: 'Redirecting to Google…' };
      },
      verifyOtp: (phone, code) =>
        wrap(async () => {
          if (hasVirtualOtp(phone)) {
            const v = verifyVirtualOtp(phone, code);
            if (!v.ok) return { ok: false as const, error: v.error };
            const lb = be.current?.virtualPhoneLogin ? be.current : createLocalBackend(localStorage);
            be.current = lb;
            return lb.virtualPhoneLogin!(phone, virtualData.current);
          }
          return be.current?.verifyOtp ? be.current.verifyOtp(phone, code) : { ok: false as const, error: 'No code was requested for this number — tap Send code first.' };
        }),
      getToken: async () => (await be.current?.accessToken().catch(() => null)) ?? null,
      signOut: async () => {
        clearAck();                                                  // the next sign-in must accept the regulatory disclosure again
        await be.current?.signOut().catch(() => undefined);
        put(REQUIRED ? null : GUEST);
      },
      deleteAccount: async () => {
        if (!user || user.id === 'guest') return { ok: false as const, error: 'Sign in first.' };
        try {
          if (be.current?.deleteAccount) await be.current.deleteAccount(user);
          else {
            const token = await be.current?.accessToken().catch(() => null);
            const r = await fetch('/api/account/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token ?? ''}` }, body: JSON.stringify({ confirm: 'DELETE' }) });
            const j = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string };
            if (!r.ok || !j.ok) return { ok: false as const, error: j.error ?? 'Could not delete the account.' };
          }
          purgeUserCache(localStorage, user.id);
          clearAck();
          await be.current?.signOut().catch(() => undefined);
          put(REQUIRED ? null : GUEST);
          return { ok: true as const };
        } catch {
          return { ok: false as const, error: 'Could not delete the account — nothing was changed.' };
        }
      },
      saveProfile,
      update: (patch) => (user && user.id !== 'guest' ? wrap(() => need().update(user, patch)) : Promise.resolve({ ok: true, user: { ...(user ?? GUEST), ...patch } as User })),
    }),
    [user, ready, wrap, put, saveProfile],
  );
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth(): Ctx {
  const c = useContext(AuthCtx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}
