import { recoveryRollingBytes } from '../src/recovery.ts'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

const owner = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'

test('real PostgreSQL recovery migration, retention, tombstones, and account isolation', async t => {
  const db = new PGlite()
  try {
    await db.exec(`
      create schema auth;
      create table auth.users(id uuid primary key);
      insert into auth.users values ('${owner}'), ('${other}');
      create role anon; create role authenticated;
      grant usage on schema auth to authenticated;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    `)
    // Start with the old schema and an existing protected copy, then apply twice.
    await db.exec(`create table public.app_recovery_snapshots (
      user_id uuid not null references auth.users(id), id text not null, created_at timestamptz not null,
      reason text not null, data_hash text not null, data jsonb not null, primary key(user_id, id));
      insert into public.app_recovery_snapshots values
        ('${owner}', 'legacy', now() - interval '2 days', 'before-cloud-replace', 'legacy-hash', '{"sessions":[]}');`)
    const sql = await readFile('supabase/recovery_snapshots.sql', 'utf8')
    await db.exec(sql)
    await db.exec(sql)
    const migration = await readFile('supabase/migrations/202612310001_atomic_recovery_deletion.sql', 'utf8')
    assert.ok(sql.trim().endsWith(migration.trim().slice('begin;'.length, -'commit;'.length).trim()))
    // Reproduce the legacy grants before testing the standalone upgrade twice.
    await db.exec(`grant delete on public.app_recovery_snapshots to authenticated;
      grant insert, update on public.app_recovery_deletions to authenticated;`)
    await db.exec(migration)
    await db.exec(migration)

    await t.test('legacy and manual copies survive routine count retention', async () => {
      await db.query(`insert into public.app_recovery_snapshots
        (user_id,id,created_at,reason,data_hash,data,retention) values
        ($1,'manual',now() - interval '1 day','manual','manual','{}','protected')`, [owner])
      for (let index = 1; index <= 35; index++) {
        await db.query(`insert into public.app_recovery_snapshots
          (user_id,id,created_at,reason,data_hash,data,retention)
          values ($1,$2,now() + ($3::text || ' seconds')::interval,'before-workout-edit',$2,'{}','rolling')`,
          [owner, `routine-${index}`, index])
      }
      const rows = await db.query<{ id: string; retention: string }>("select id,coalesce(retention,'protected') as retention from public.app_recovery_snapshots")
      assert.equal(rows.rows.length, 22)
      assert.equal(rows.rows.find(row => row.id === 'legacy')?.retention, 'protected')
      assert.equal(rows.rows.some(row => row.id === 'manual'), true)
      assert.equal((await db.query('select id from public.app_recovery_deletions')).rows.length, 15)
    })

    await t.test('automatic copies are limited to three within the overall rolling limit', async () => {
      for (let index = 1; index <= 5; index++) {
        await db.query(`insert into public.app_recovery_snapshots
          (user_id,id,created_at,reason,data_hash,data,retention)
          values ($1,$2,now() + ($3::text || ' seconds')::interval,'automatic',$2,'{}','rolling')`,
          [owner, `auto-${index}`, index + 40])
      }
      assert.equal((await db.query("select id from public.app_recovery_snapshots where reason='automatic'")).rows.length, 3)
      assert.equal((await db.query("select id from public.app_recovery_snapshots where retention='rolling'")).rows.length, 20)
    })

    await t.test('an old offline client cannot resurrect a deleted copy', async () => {
      await db.query(`insert into public.app_recovery_snapshots
        (user_id,id,created_at,reason,data_hash,data)
        values ($1,'routine-1',now(),'before-workout-edit','old','{}')`, [owner])
      assert.equal((await db.query("select id from public.app_recovery_snapshots where id='routine-1'")).rows.length, 0)
    })

    await t.test('pinned automatic copies survive retention, older clients, and repeated migrations', async () => {
      await db.query("update public.app_recovery_snapshots set retention='protected' where id='auto-5'")
      await db.query(`insert into public.app_recovery_snapshots
        (user_id,id,created_at,reason,data_hash,data)
        values ($1,'auto-5',now(),'automatic','old-client','{}')
        on conflict(user_id,id) do update set retention=excluded.retention`, [owner])
      await db.exec(sql)
      for (let index = 6; index <= 10; index++) {
        await db.query(`insert into public.app_recovery_snapshots
          (user_id,id,created_at,reason,data_hash,data,retention)
          values ($1,$2,now() + ($3::text || ' seconds')::interval,'automatic',$2,'{}','rolling')`,
          [owner, `auto-${index}`, index + 40])
      }
      assert.equal((await db.query<{ retention: string }>("select retention from public.app_recovery_snapshots where id='auto-5'")).rows[0].retention, 'protected')
    })

    await t.test('large rolling payloads obey the byte budget without removing protected copies', async () => {
      for (let index = 1; index <= 4; index++) {
        const data = JSON.stringify({ sessions: [], payload: randomBytes(7 * 1024 * 1024).toString('base64') })
        await db.query(`insert into public.app_recovery_snapshots
          (user_id,id,created_at,reason,data_hash,data,retention)
          values ($1,$2,now() + ($3::text || ' seconds')::interval,'before-cloud-replace',$2,$4,'rolling')`,
          [owner, `large-${index}`, index + 100, data])
      }
      const size = await db.query<{ bytes: number }>("select sum(retention_bytes)::integer as bytes from public.app_recovery_snapshots where retention='rolling'")
      assert.ok(size.rows[0].bytes <= 20 * 1024 * 1024)
      assert.equal((await db.query("select id from public.app_recovery_snapshots where id in ('legacy','manual')")).rows.length, 2)
      assert.equal((await db.query("select id from public.app_recovery_snapshots where id='large-4'")).rows.length, 1)
    })

    await t.test('compression and tied timestamps cannot change which copies fit', async () => {
      const data = JSON.stringify({ sessions: [], note: 'é,":', payload: 'x'.repeat(5.25 * 1024 * 1024) })
      for (const id of ['z', 'B', 'a', 'A', 'c']) {
        await db.query(`insert into public.app_recovery_snapshots
          (user_id,id,created_at,reason,data_hash,data,retention)
          values ($1,$2,'2099-01-01','before-cloud-replace',$2,$3,'rolling')`, [owner, id, data])
      }
      const result = await db.query<{ id: string; retention_bytes: number }>(
        `select id, retention_bytes from public.app_recovery_snapshots where retention='rolling' order by id collate "C"`)
      assert.deepEqual(result.rows.map(row => row.id), ['A', 'B', 'a'])
      assert.equal(result.rows[0].retention_bytes, recoveryRollingBytes(data))
      assert.equal((await db.query("select id from public.app_recovery_deletions where id in ('z','c')")).rows.length, 2)
    })

    await t.test('authenticated and anonymous clients cannot read another account', async () => {
      await db.exec(`set role authenticated; set request.jwt.claim.sub = '${other}';`)
      assert.equal((await db.query('select id from public.app_recovery_snapshots')).rows.length, 0)
      await assert.rejects(db.query(`insert into public.app_recovery_snapshots
        (user_id,id,created_at,reason,data_hash,data) values ($1,'cross-account',now(),'manual','x','{}')`, [owner]), /row-level security/)
      await db.exec('reset role; set role anon;')
      await assert.rejects(db.query('select id from public.app_recovery_snapshots'), /permission denied/)
      await db.exec('reset role;')
    })

    await t.test('a late replacement cannot inherit an approved deletion, even with the same stored hash', async () => {
      const original = {
        id: 'pending', reason: 'manual', created_at: '2026-10-19T13:00:00.000Z',
        data_hash: 'same', data: { sessions: [], restSeconds: 100 }, retention: 'protected',
      }
      const changed = { ...original, data: { restSeconds: 888, sessions: [] } }
      await db.exec(`set role authenticated; set request.jwt.claim.sub = '${owner}';`)
      const insert = () => db.query(`insert into public.app_recovery_snapshots
        (user_id,id,created_at,reason,data_hash,data,retention)
        values ($1,$2,$3,$4,$5,$6,$7)`, [owner, original.id, original.created_at, original.reason,
        original.data_hash, JSON.stringify(original.data), original.retention])
      await insert()
      await db.query("update public.app_recovery_snapshots set data=$1 where id='pending'", [JSON.stringify(changed.data)])
      const remove = async (expected: unknown, user = owner, id = original.id) =>
        (await db.query<{ ok: boolean }>('select public.delete_recovery_copy_if_unchanged($1,$2,$3) as ok',
          [user, id, expected === null ? null : JSON.stringify(expected)])).rows[0].ok
      const copies = () => db.query("select data from public.app_recovery_snapshots where id='pending'")
      const records = () => db.query("select deleted_at from public.app_recovery_deletions where id='pending'")
      await assert.rejects(db.query("insert into public.app_recovery_deletions(user_id,id) values ($1,'pending')", [owner]), /permission denied/)
      await assert.rejects(db.query("delete from public.app_recovery_snapshots where id='pending'"), /permission denied/)
      for (const stale of [null, original, { ...changed, retention: 'rolling' }, { ...changed, reason: 'automatic' },
        { ...changed, data_hash: 'other' }, { ...changed, created_at: '2026-10-19T13:00:00.000001Z' }]) {
        assert.equal(await remove(stale), false)
      }
      assert.deepEqual((await copies()).rows, [{ data: changed.data }])
      assert.deepEqual((await records()).rows, [])
      await db.exec(`set request.jwt.claim.sub = '${other}';`)
      await assert.rejects(remove(changed), /permission denied/)
      assert.equal(await remove(changed, other), false)
      await db.exec('reset role; set role anon;')
      await assert.rejects(remove(changed), /permission denied/)
      await db.exec(`reset role;
        alter table public.app_recovery_deletions add constraint simulated_failure check (id <> 'pending');`)
      await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub = '${owner}';`)
      await assert.rejects(remove(changed), /simulated_failure/)
      assert.deepEqual((await copies()).rows, [{ data: changed.data }])
      assert.deepEqual((await records()).rows, [])
      await db.exec(`reset role; alter table public.app_recovery_deletions drop constraint simulated_failure;
        set role authenticated;`)
      assert.equal(await remove(changed), true)
      const first = (await records()).rows
      assert.equal(first.length, 1)
      assert.equal(await remove(changed), true)
      assert.equal(await remove(null), true)
      await insert()
      assert.deepEqual((await records()).rows, first)
      assert.deepEqual((await copies()).rows, [])
      assert.equal(await remove(null, owner, 'never-uploaded'), true)
      assert.equal((await db.query("select id from public.app_recovery_deletions where id='never-uploaded'")).rows.length, 1)
      await db.exec('reset role;')
    })

    await t.test('authenticated rotation still protects pinned rows and records deleted IDs for this account only', async () => {
      await db.exec(`set role authenticated; set request.jwt.claim.sub = '${other}';`)
      for (let index = 0; index < 5; index++) {
        await db.query(`insert into public.app_recovery_snapshots
          (user_id,id,created_at,reason,data_hash,data,retention)
          values ($1,$2,'2026-10-19 13:00Z'::timestamptz + $3 * interval '1 second','automatic','hash','{}',$4)`,
          [other, index === 0 ? 'pending' : 'auto-' + index, index, index === 0 ? 'protected' : null])
      }
      assert.equal((await db.query('select id from public.app_recovery_snapshots')).rows.length, 4)
      assert.deepEqual((await db.query('select id from public.app_recovery_deletions')).rows, [{ id: 'auto-1' }])
      const expected = { id: 'auto-2', created_at: '2026-10-19T13:00:02.000Z', reason: 'automatic', data_hash: 'hash', data: {}, retention: null }
      const result = await db.query("select public.delete_recovery_copy_if_unchanged($1,'auto-2',$2) as ok",
        [other, JSON.stringify(expected)])
      assert.deepEqual(result.rows, [{ ok: true }])
      assert.equal((await db.query("select id from public.app_recovery_snapshots where id='pending'")).rows.length, 1)
      assert.equal((await db.query('select id from public.app_recovery_deletions')).rows.length, 2)
      await db.exec('reset role;')
    })
  } finally { await db.close() }
})
