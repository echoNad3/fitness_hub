import { readFile } from 'node:fs/promises'
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../src/cloudConfig.ts'

const tables = ['app_state', 'app_recovery_snapshots', 'app_recovery_deletions']
const schemaSql = `${await readFile('supabase/app_state.sql', 'utf8')}\n${await readFile('supabase/recovery_snapshots.sql', 'utf8')}`
  .replace(/\s+/g, ' ')
  .toLowerCase()

function requireSchemaRule(rule: string, sql = schemaSql) {
  if (!sql.includes(rule.replace(/\s+/g, ' ').toLowerCase())) {
    throw new Error(`Checked-in Supabase security rule is missing: ${rule}`)
  }
}

for (const table of tables) {
  requireSchemaRule(`alter table public.${table} enable row level security;`)
  requireSchemaRule(`revoke all on public.${table} from anon;`)
}

for (const table of tables) {
  requireSchemaRule(`on public.${table} for select using (auth.uid() = user_id);`)
  // Deletion records are read-only to the client. Check the restricted function below.
  if (table === 'app_recovery_deletions') continue
  requireSchemaRule(`on public.${table} for insert with check (auth.uid() = user_id);`)
  requireSchemaRule(`on public.${table} for update using (auth.uid() = user_id) with check (auth.uid() = user_id);`)
}

const migration = (await readFile('supabase/migrations/202612310001_atomic_recovery_deletion.sql', 'utf8'))
  .replace(/\s+/g, ' ').toLowerCase()
const remove = 'public.delete_recovery_copy_if_unchanged(uuid, text, jsonb)'
for (const sql of [schemaSql, migration]) {
  requireSchemaRule('revoke delete, truncate on public.app_recovery_snapshots from public, anon, authenticated;', sql)
  requireSchemaRule('revoke insert, update, delete, truncate on public.app_recovery_deletions from public, anon, authenticated;', sql)
  requireSchemaRule(`revoke all on function ${remove} from public, anon;`, sql)
  requireSchemaRule(`grant execute on function ${remove} to authenticated;`, sql)
  requireSchemaRule("returns boolean language plpgsql security definer set search_path = ''", sql)
  requireSchemaRule('if p_user_id is null or auth.uid() is distinct from p_user_id then raise insufficient_privilege', sql)
  requireSchemaRule('where user_id = p_user_id and id = p_id for update;', sql)
  requireSchemaRule("p_expected->'data' is distinct from current_copy.data", sql)
  requireSchemaRule('delete from public.app_recovery_snapshots where user_id = p_user_id and id = p_id;', sql)
  if (/create policy [^;]* on public\.app_recovery_(?:deletions for (?:all|insert|update|delete)|snapshots for (?:all|delete))\b/.test(sql)) {
    throw new Error('Recovery deletion must only be available through the verified owner operation.')
  }
}

for (const table of tables) {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${table}?select=user_id&limit=1`, {
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
    },
  })

  // Tables with anon privileges revoked return 401/403 before RLS runs. That is an equally valid
  // (and stricter) result: an anonymous client still cannot read a row.
  if (response.status === 401 || response.status === 403) {
    continue
  }
  if (!response.ok) {
    throw new Error(`Anonymous RLS check for ${table} failed with HTTP ${response.status}.`)
  }

  const rows = await response.json()
  if (!Array.isArray(rows)) {
    throw new Error(`Anonymous RLS check for ${table} returned an invalid response.`)
  }
  if (rows.length !== 0) {
    throw new Error(`SECURITY FAILURE: anonymous clients can read ${table} rows.`)
  }
}

console.log('Supabase RLS check passed: live anonymous reads return zero rows and checked-in writes are owner-only.')
