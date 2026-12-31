import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const userId = '11111111-1111-4111-8111-111111111111'
const accountTime = Date.parse('2026-10-19T13:00:00Z')

async function savedSessions(page: Page) {
  return page.evaluate(async () => {
    const storage = await import('/src/workoutStorage.ts')
    await storage.waitForWorkoutWrites()
    return JSON.parse(storage.getWorkoutDataRaw()!).sessions
  })
}

async function openCopies(page: Page) {
  await page.getByRole('button', { name: /Settings Backups/ }).click()
  await page.getByRole('button', { name: /Recovery copies/ }).click()
  return page.getByRole('dialog', { name: 'Recovery copies' })
}

async function exportFile(page: Page, name: RegExp) {
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name }).click()
  return readFile((await (await download).path())!)
}

async function seedArchive(page: Page, scenario: 'reordered' | 'changed' | 'modern') {
  await page.route('**/android-release.json*', route => route.fulfill({ json: { build: 82, publishedAt: accountTime } }))
  await page.goto('/')
  await expect(page.getByRole('button', { name: /Start workout/ })).toBeVisible()
  const { data, copies, modern } = await page.evaluate(async ({ id, now }) => {
    const storage = await import('/src/workoutStorage.ts')
    const { createRecoverySnapshot } = await import('/src/recovery.ts')
    await storage.waitForWorkoutWrites()
    const data = JSON.parse(storage.getWorkoutDataRaw()!)
    data.sessions = ['success', 'failure'].map((result, index) => {
      const workout = structuredClone(data.templates[index])
      const group = workout.groups[0]
      const lift = group.variants[0]
      lift.weight = 30.5 + index
      const createdAt = now - (index + 10) * 86_400_000
      return {
        id: 'history-' + index, createdAt, finishedAt: createdAt + 1_800_000, endedEarly: true,
        programId: data.activeProgramId, programName: 'Original program', workoutId: workout.id,
        workoutName: workout.name, workoutSnapshot: workout,
        groupEntries: { [group.id]: { activeVariantId: lift.id, entries: { [lift.id]: { result, weight: lift.weight } } } },
      }
    })
    const copies = Array.from({ length: 26 }, (_, index) => {
      const stale = index >= 23
      const copy = createRecoverySnapshot({
        ...data, restSeconds: 100 + index,
        ...(stale ? { variantPrefs: { ...data.variantPrefs, removed: 'old-exercise' } } : {}),
      }, stale ? 'before-workout-edit' : 'before-cloud-replace', { id: 'old-' + index, now: now - (index ? index * 60_000 : 15_000) })
      // These objects are already in sorted order. The old format hashed that exact JSON
      // without a version prefix and did not store an owner or retention.
      copy.hash = copy.hash.slice(3)
      delete copy.retention
      return copy
    })
    localStorage.setItem('fitness-hub-recovery-v1', JSON.stringify({ copies, deletedIds: [] }))
    localStorage.setItem('fitness-hub-v1', JSON.stringify(data))
    localStorage.setItem('fitness-hub-v1-updated-at', String(now))
    localStorage.setItem('fitness-hub-v1-synced-account', id)
    localStorage.setItem('sb-jrsowjbxenkrmzzknnab-auth-token', JSON.stringify({
      access_token: 'test-token', refresh_token: 'test-refresh', token_type: 'bearer',
      expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id, email: 'test@example.com' },
    }))
    const modern = createRecoverySnapshot(data, 'manual', { id: 'modern', now })
    return { data, copies, modern }
  }, { id: userId, now: accountTime })

  const source = scenario === 'modern' ? modern : copies[0]
  // A jsonb read can reorder fields. A changed value with the same stored hash must still fail.
  const reordered = Object.fromEntries(Object.entries(source.data).reverse())
  if (scenario === 'changed') reordered.restSeconds = Number(reordered.restSeconds) + 1
  const rows = [{
    id: source.id, reason: source.reason, data_hash: source.hash, data: reordered,
    created_at: new Date(source.createdAt).toISOString(), retention: source.retention ?? null,
  }]
  const writes: string[] = []
  await page.route('https://jrsowjbxenkrmzzknnab.supabase.co/**', route => {
    const request = route.request()
    const url = new URL(request.url())
    const table = url.pathname.split('/').pop()
    if (request.method() !== 'GET') {
      writes.push(request.method() + ' ' + table)
      if (table === 'app_recovery_snapshots' && request.method() === 'POST') rows.push(...request.postDataJSON())
      return route.fulfill({ json: [] })
    }
    if (table === 'app_state') return route.fulfill({ json: { data, updated_at: new Date(accountTime).toISOString() } })
    if (table === 'app_recovery_snapshots') {
      const filter = url.searchParams.get('id')
      return route.fulfill({ json: filter ? rows.filter(row => filter.includes(row.id)) : rows.map(({ data: _, ...meta }) => meta) })
    }
    return route.fulfill({ json: [] })
  })
  await page.reload()
  await expect(page.getByRole('button', { name: 'History 2 workouts' })).toBeVisible()
  expect(await savedSessions(page)).toEqual(data.sessions)
  return { data, copies, rows, writes }
}

test('upgrading a large protected archive verifies reordered copies and keeps all history through export and restore', async ({ page, browser, baseURL, ignoreHTTPSErrors }) => {
  const { data, copies, rows, writes } = await seedArchive(page, 'reordered')
  const list = await openCopies(page)
  await expect(list.getByText('Cloud synced', { exact: true })).toBeVisible()
  await expect(list).not.toContainText(/damaged|unreadable/i)
  await expect(list).toContainText('0 rotating · 26 protected')
  const replacements = list.getByRole('button', { name: /Before cloud replacement/ })
  await expect(replacements).toHaveCount(20)
  await expect(replacements.first()).toContainText('In account')
  await expect(replacements.first()).toContainText(/\d+:\d\d:45/)
  await expect(replacements.nth(1)).toContainText(/\d+:\d\d:00/)
  await expect(replacements.nth(1)).toContainText('Device only')
  await expect(list.getByRole('button', { name: /Before workout edit/ })).toHaveCount(0)
  await list.getByRole('button', { name: 'Older copies (6)' }).click()
  await expect(replacements).toHaveCount(23)
  const recovered = list.getByRole('button', { name: /Before workout edit/ })
  await expect(recovered).toHaveCount(3)
  await recovered.first().click()
  const usable = JSON.parse((await exportFile(page, /Export this copy/)).toString())
  expect(usable.sessions).toEqual(data.sessions)
  expect(usable.variantPrefs).toEqual(data.variantPrefs)
  await page.getByRole('dialog', { name: 'Recovery copy' }).getByRole('button', { name: 'Back' }).click()
  await expect(recovered).toHaveCount(3)
  expect(writes).toEqual([])
  await list.getByRole('button', { name: 'Create copy now' }).click()
  await expect.poll(() => writes).toEqual(['POST app_recovery_snapshots'])
  expect(rows[1]).toMatchObject({ reason: 'manual', user_id: userId, data: { sessions: data.sessions } })
  await page.reload()
  const reopened = await openCopies(page)
  await expect(reopened.getByText('Cloud synced', { exact: true })).toBeVisible()
  await expect(reopened.getByRole('button', { name: 'Older copies (7)' })).toBeVisible()
  await expect(replacements).toHaveCount(19)
  await expect(reopened.getByRole('button', { name: /Manual copy/ })).toContainText('In account')
  expect(writes).toEqual(['POST app_recovery_snapshots'])
  const stored = await page.evaluate(async () => {
    const { loadRecoveryStore, isProtectedRecoveryCopy } = await import('/src/recovery.ts')
    const { isValidBackup } = await import('/src/dataValidation.ts')
    return loadRecoveryStore(isValidBackup).copies.filter(isProtectedRecoveryCopy)
  })
  expect(stored).toHaveLength(copies.length + 1)
  for (const copy of copies) expect(stored.find(entry => entry.id === copy.id)).toEqual(copy)
  expect(await savedSessions(page)).toEqual(data.sessions)
  await reopened.getByRole('button', { name: 'Close' }).click()
  const buffer = await exportFile(page, /Save backup file/)
  expect(JSON.parse(buffer.toString()).sessions).toEqual(data.sessions)
  const fresh = await browser.newPage({ baseURL, ignoreHTTPSErrors })
  try {
    await fresh.route('**/android-release.json*', route => route.fulfill({ json: { build: 82, publishedAt: accountTime } }))
    await fresh.goto('/')
    await fresh.getByRole('button', { name: /Settings Backups/ }).click()
    const chooser = fresh.waitForEvent('filechooser')
    await fresh.getByRole('button', { name: /Restore from file/ }).click()
    await (await chooser).setFiles({ name: 'history.json', mimeType: 'application/json', buffer })
    await fresh.getByRole('dialog', { name: 'Import this backup?' }).getByRole('button', { name: 'Import' }).click()
    await expect(fresh.getByText('Backup imported.')).toBeVisible()
    await fresh.reload()
    await expect(fresh.getByRole('button', { name: 'History 2 workouts' })).toBeVisible()
    expect(await savedSessions(fresh)).toEqual(data.sessions)
  } finally {
    await fresh.close()
  }
})

test('a changed account copy stops rotation and uploads without sacrificing local copies or workout history', async ({ page }) => {
  const { data, writes, rows, copies } = await seedArchive(page, 'changed')
  const list = await openCopies(page)
  await expect(list.getByText('Cloud sync paused', { exact: true })).toBeVisible()
  await list.getByText('1 account copy needs verification').click()
  await expect(list.getByText(/Contents could not be verified/)).toBeVisible()
  await expect(list.getByText('Account copies were left unchanged.')).toBeVisible()
  await list.getByRole('button', { name: 'Create copy now' }).click()
  await expect(list.getByRole('button', { name: /Manual copy/ })).toContainText('Pending sync')
  await expect(list.getByText('Cloud sync paused', { exact: true })).toBeVisible()
  await page.reload()
  const reopened = await openCopies(page)
  await expect(reopened.getByText('Cloud sync paused', { exact: true })).toBeVisible()
  await expect(reopened.getByRole('button', { name: /Manual copy/ })).toContainText('Pending sync')
  expect(writes).toEqual([])
  expect(rows).toHaveLength(1)
  expect(await savedSessions(page)).toEqual(data.sessions)

  // Only after the mock service returns the intact original may the queued backup upload.
  rows[0].data = Object.fromEntries(Object.entries(copies[0].data).reverse())
  await reopened.getByRole('button', { name: 'Retry sync' }).click()
  await expect(reopened.getByText('Cloud synced', { exact: true })).toBeVisible()
  await expect(reopened.getByText('1 account copy needs verification')).toHaveCount(0)
  await expect(reopened.getByRole('button', { name: /Manual copy/ })).toContainText('In account')
  expect(writes).toEqual(['POST app_recovery_snapshots'])
  expect(rows[1]).toMatchObject({ reason: 'manual', user_id: userId, data: { sessions: data.sessions } })
  expect(await savedSessions(page)).toEqual(data.sessions)
})

test('removing a verified older device original keeps account verification working after restart', async ({ page }) => {
  const { data, rows, writes } = await seedArchive(page, 'reordered')
  const list = await openCopies(page)
  await expect(list.getByText('Cloud synced', { exact: true })).toBeVisible()
  await list.getByRole('button', { name: /Before cloud replacement/ }).first().click()
  await page.getByRole('button', { name: 'Delete copy' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete recovery copy?' })
  await expect(confirm).toContainText('this device')
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(confirm).toHaveCount(0)
  await page.reload()
  const reopened = await openCopies(page)
  await expect(reopened.getByText('Cloud synced', { exact: true })).toBeVisible()
  await expect(reopened).toContainText('25 protected')
  expect(writes).toEqual([])
  expect(await savedSessions(page)).toEqual(data.sessions)
  rows[0].data.restSeconds = 888
  await page.reload()
  await expect((await openCopies(page)).getByText('Cloud sync paused', { exact: true })).toBeVisible()
  expect(writes).toEqual([])
})

test('deleting an account copy preserves a late replacement and retries only the approved contents', async ({ page }) => {
  const { data, rows, writes } = await seedArchive(page, 'modern')
  const list = await openCopies(page)
  await expect(list.getByText('Cloud synced', { exact: true })).toBeVisible()
  const original = structuredClone(rows[0])
  const requests: unknown[] = []
  await page.route('**/rest/v1/**', route => {
    const request = route.request()
    if (request.method() === 'GET') return route.fallback()
    // Another device changed the payload after the final verification read.
    if (!requests.length && !writes.length) rows[0].data.restSeconds = 888
    if (request.url().endsWith('/rpc/delete_recovery_copy_if_unchanged')) {
      const body = request.postDataJSON()
      requests.push(body)
      const matches = rows[0].data.restSeconds === body.p_expected?.data?.restSeconds
      if (matches) rows.pop()
      return route.fulfill({ json: matches })
    }
    if (request.method() === 'DELETE') rows.pop()
    return route.fallback()
  })
  await list.getByRole('button', { name: /Manual copy/ }).click()
  await page.getByRole('button', { name: 'Delete copy' }).click()
  await page.getByRole('dialog', { name: 'Delete recovery copy?' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect.poll(() => requests.length + writes.filter(write => write.startsWith('DELETE')).length).toBe(1)
  expect(rows[0]?.data.restSeconds).toBe(888)
  expect(writes).toEqual([])
  expect(requests[0]).toEqual({ p_user_id: userId, p_id: original.id, p_expected: original })
  await page.getByRole('button', { name: /Recovery copies/ }).click()
  await expect(list.getByText('Cloud sync paused', { exact: true })).toBeVisible()
  await page.reload()
  const reopened = await openCopies(page)
  await expect(reopened.getByText('Cloud sync paused', { exact: true })).toBeVisible()
  expect(requests).toHaveLength(1)
  rows[0] = original
  await reopened.getByRole('button', { name: 'Retry sync' }).click()
  await expect(reopened.getByText('Cloud synced', { exact: true })).toBeVisible()
  expect(requests).toHaveLength(2)
  expect(rows).toEqual([])
  expect(writes).toEqual([])
  expect(await savedSessions(page)).toEqual(data.sessions)
})

test('a missing deletion RPC keeps the request queued and a lost reply reconciles without deleting twice', async ({ page }) => {
  const { rows, writes } = await seedArchive(page, 'modern')
  const list = await openCopies(page)
  await expect(list.getByText('Cloud synced', { exact: true })).toBeVisible()
  let attempts = 0
  await page.route('**/rest/v1/rpc/delete_recovery_copy_if_unchanged', route => {
    attempts++
    if (attempts === 1) return route.fulfill({ status: 404, json: { message: 'RPC missing' } })
    rows.pop()
    return route.abort('failed')
  })
  await page.route('**/rest/v1/app_recovery_deletions*', route => {
    if (route.request().method() !== 'GET') return route.fallback()
    return route.fulfill({ json: rows.length ? [] : [{ id: 'modern' }] })
  })
  await list.getByRole('button', { name: /Manual copy/ }).click()
  await page.getByRole('button', { name: 'Delete copy' }).click()
  await page.getByRole('dialog', { name: 'Delete recovery copy?' }).getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('button', { name: /Recovery copies/ }).click()
  await expect(list.getByText('Cloud sync paused', { exact: true })).toBeVisible()
  expect(attempts).toBe(1)
  expect(rows).toHaveLength(1)
  expect(writes).toEqual([])
  await list.getByRole('button', { name: 'Retry sync' }).click()
  await expect.poll(() => attempts).toBe(2)
  await expect(list.getByText('Cloud sync paused', { exact: true })).toBeVisible()
  await page.reload()
  const reopened = await openCopies(page)
  await expect(reopened.getByText('Cloud synced', { exact: true })).toBeVisible()
  await expect(reopened.getByRole('button', { name: /Manual copy/ })).toHaveCount(0)
  expect(attempts).toBe(2)
  expect(writes).toEqual([])
})

test('a successful request alone cannot mark a missing backup as in the account', async ({ page }) => {
  const { data } = await seedArchive(page, 'reordered')
  const list = await openCopies(page)
  await expect(list.getByText('Cloud synced', { exact: true })).toBeVisible()
  await page.route('**/rest/v1/app_recovery_snapshots*', route => route.request().method() === 'POST'
    ? route.fulfill({ json: [] }) : route.fallback())
  await list.getByRole('button', { name: 'Create copy now' }).click()
  await expect(list.getByText('Cloud sync paused', { exact: true })).toBeVisible()
  await expect(list.getByRole('button', { name: /Manual copy/ })).toContainText('Pending sync')
  expect(await savedSessions(page)).toEqual(data.sessions)
})

test('a verified account copy can replace unreadable device JSON while keeping the original bytes', async ({ page }) => {
  const { data, writes } = await seedArchive(page, 'modern')
  const list = await openCopies(page)
  await expect(list.getByText('Cloud synced', { exact: true })).toBeVisible()
  await expect(list.getByRole('button', { name: /Manual copy/ })).toBeVisible()
  const broken = '{"data":{"sessions":['
  await page.evaluate(raw => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('fitness-hub-recovery')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('copies', 'readwrite')
      const store = tx.objectStore('copies')
      const copy = store.get('modern')
      copy.onsuccess = () => store.put({ ...copy.result, encoding: 'json', payload: new Blob([raw]) })
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onabort = () => reject(tx.error)
    }
  }), broken)

  // An older tab leaves a new local copy. Its migration commits before the account read.
  // The pending repair still needs the unreadable record's original metadata and bytes.
  await page.evaluate(async () => {
    const { createRecoverySnapshot } = await import('/src/recovery.ts')
    const late = createRecoverySnapshot({ sessions: [], restSeconds: 180 }, 'manual', { id: 'late', now: 1 })
    localStorage.setItem('fitness-hub-recovery-v1', JSON.stringify({ copies: [late], deletedIds: [] }))
  })
  await page.reload()
  const repaired = await openCopies(page)
  await expect(repaired.getByText('Cloud synced', { exact: true })).toBeVisible()
  await expect(repaired).not.toContainText(/damaged|unreadable/i)
  // The late legacy write is dated 1970, so it is last in the archive.
  await expect(repaired.getByRole('button', { name: /Manual copy/ })).toHaveCount(1)
  await repaired.getByRole('button', { name: 'Older copies (8)' }).click()
  await expect(repaired.getByRole('button', { name: /Manual copy/ })).toHaveCount(2)
  await expect(repaired.getByRole('button', { name: /Manual copy/ }).first()).toContainText('In account')
  await expect(repaired.getByRole('button', { name: /Manual copy/ }).last()).toContainText('Device only')
  await page.reload()
  await expect(page.getByRole('button', { name: 'History 2 workouts' })).toBeVisible()
  const local = await page.evaluate(async () => {
    const { recoveryReady, getInitializedRecoveryStore } = await import('/src/recoveryStorage.ts')
    await recoveryReady()
    const copy = getInitializedRecoveryStore()?.copies.find(c => c.id === 'modern')
    const originals = await new Promise<Blob[]>((resolve, reject) => {
      const request = indexedDB.open('fitness-hub-recovery')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const tx = db.transaction('metadata', 'readonly')
        const meta = tx.objectStore('metadata')
        const keys = meta.getAllKeys()
        const values = meta.getAll()
        tx.oncomplete = () => {
          db.close()
          resolve(keys.result.flatMap((key, index) =>
            Array.isArray(key) && key[0] === 'unreadable' && key[1] === 'modern' && typeof key[2] === 'number'
              ? [values.result[index].payload] : []))
        }
        tx.onabort = () => reject(tx.error)
      }
    })
    return { copy, originals: await Promise.all(originals.map(raw => raw.text())) }
  })
  expect(local.originals).toEqual([broken])
  expect(local.copy).toMatchObject({ owner: userId, data: { sessions: data.sessions } })
  expect(await savedSessions(page)).toEqual(data.sessions)
  expect(writes).toEqual([])
})
