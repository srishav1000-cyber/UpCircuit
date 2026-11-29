// Account-delete cleanup. The primary path is the delete_my_data() RPC (docs/ENTERPRISE_SCHEMA_P1.sql); when a deployment does not have it
// (older schema) the service-role client purges the user's rows directly. Pure over an injected fetch so it is unit-tested.
export const PURGE_TABLES: { table: string; col: string }[] = [
  { table: 'alert_deliveries', col: 'user_id' },
  { table: 'alert_history', col: 'user_id' },
  { table: 'alert_rules', col: 'user_id' },
  { table: 'watchlists', col: 'user_id' },
  { table: 'portfolios', col: 'user_id' },
  { table: 'push_subscriptions', col: 'user_id' },
  { table: 'preferences', col: 'user_id' },
  { table: 'user_roles', col: 'user_id' },
  { table: 'user_profiles', col: 'id' },
  { table: 'profiles', col: 'id' },
];

export interface PurgeResult { ok: boolean; deleted: string[]; failed: string[] }

/** DELETE the user's rows table by table with the service-role headers. A table that does not exist (404) is skipped, any other failure is reported. */
export async function purgeAccountRows(base: string, headers: Record<string, string>, userId: string, f: typeof fetch = (...a) => fetch(...a)): Promise<PurgeResult> {
  const root = base.replace(/\/+$/, '');
  const deleted: string[] = [], failed: string[] = [];
  for (const { table, col } of PURGE_TABLES) {
    const r = await f(`${root}/rest/v1/${table}?${col}=eq.${encodeURIComponent(userId)}`, { method: 'DELETE', headers, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (r && r.ok) deleted.push(table);
    else if (r && r.status === 404) continue;
    else failed.push(table);
  }
  return { ok: failed.length === 0, deleted, failed };
}
