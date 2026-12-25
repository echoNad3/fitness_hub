import { expect, test } from '@playwright/test'

test('1.0 resume links cannot stall backup uploads or change any of 58 workouts', async ({ page }) => {
  const owner = '11111111-1111-4111-8111-111111111111'
  const now = Date.parse('2026-12-25T10:00:00Z')
  await page.route('**/android-release.json*', route => route.fulfill({ json: { build: 82, publishedAt: now } }))
  await page.goto('/')
  await expect(page.getByRole('button', { name: /Start workout/ })).toBeVisible()
  const { data, originals, pending } = await page.evaluate(async ({ owner, now }) => {
    const storage = await import('/src/workoutStorage.ts')
    const { createRecoverySnapshot, persistRecoveryStore } = await import('/src/recovery.ts')
    await storage.waitForWorkoutWrites()
    const data = JSON.parse(storage.getWorkoutDataRaw()!)
    const session = (i: number, createdAt: number, finished = true) => {
      const template = data.templates[i % 2]
      const group = template.groups[0]
      const id = group.activeVariantId
      return {
        id: 'session-' + i, workoutId: template.id, createdAt,
        ...(finished ? { finishedAt: createdAt + 1_800_000, endedEarly: true } : {}),
        groupEntries: { [group.id]: { activeVariantId: id, entries: {
          [id]: { weight: 20 + i / 2, result: i % 2 ? 'failure' : 'success' },
        } } },
      }
    }
    data.sessions = Array.from({ length: 58 }, (_, i) => {
      const workoutSnapshot = structuredClone(data.templates[i % 2])
      workoutSnapshot.groups[0].variants[0].weight = 20 + i / 2
      return {
        ...session(i, now - (i + 1) * 86_400_000), workoutSnapshot,
        programId: data.activeProgramId, programName: data.programs[0].name, workoutName: workoutSnapshot.name,
      }
    })
    // 1.0 let History reopen a finished session and kept independent A/B resume links.
    const originals = ['2026-08-03T18:27:45Z', '2026-08-04T17:22:19Z', '2026-08-04T17:23:28Z'].map((date, i) => {
      const createdAt = Date.parse(date)
      const a = session(0, createdAt - 5_000_000, i !== 2)
      const b = session(1, createdAt - 2_000_000, false)
      const payload = {
        sessions: i ? [b, a] : [a], variantPrefs: data.variantPrefs, templates: data.templates,
        baselineResults: data.baselineResults, expandedBySession: {}, scrollBySession: {},
        currentSessionByWorkout: { [a.workoutId]: a.id, ...(i ? { [b.workoutId]: b.id } : {}) },
        restSeconds: 90,
      }
      // Version 1 fingerprinted the original insertion order, before PostgreSQL reordered JSON.
      const raw = JSON.stringify(payload)
      let h = 0x811c9dc5
      for (let j = 0; j < raw.length; j++) h = Math.imul(h ^ raw.charCodeAt(j), 0x01000193)
      const hash = raw.length + '-' + (h >>> 0).toString(16).padStart(8, '0')
      return { id: 'aug-' + i, reason: 'before-workout-edit', createdAt, hash, data: payload }
    })
    const pending = { ...createRecoverySnapshot(data, 'automatic', { id: 'queued', now }), owner }
    if (!await persistRecoveryStore({ copies: [pending], deletedIds: [] })) throw Error('Could not seed pending backup')
    localStorage.setItem('fitness-hub-recovery-v1', JSON.stringify({ copies: originals, deletedIds: [] }))
    localStorage.setItem('fitness-hub-v1', JSON.stringify(data))
    localStorage.setItem('fitness-hub-v1-updated-at', String(now))
    localStorage.setItem('fitness-hub-v1-synced-account', owner)
    localStorage.setItem('sb-jrsowjbxenkrmzzknnab-auth-token', JSON.stringify({
      access_token: 'test-token', refresh_token: 'test-refresh', token_type: 'bearer',
      expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: owner, email: 'test@example.com' },
    }))
    return { data, originals, pending }
  }, { owner, now })

  const rows = originals.map(copy => ({
    id: copy.id, reason: copy.reason, created_at: new Date(copy.createdAt).toISOString(),
    data_hash: copy.hash, retention: null, data: Object.fromEntries(Object.entries(copy.data).reverse()),
  }))
  const writes: string[] = []
  await page.route('https://jrsowjbxenkrmzzknnab.supabase.co/**', route => {
    const request = route.request()
    const url = new URL(request.url())
    const table = url.pathname.split('/').pop()
    if (request.method() !== 'GET') {
      writes.push(request.method() + ' ' + table)
      if (request.method() === 'POST' && table === 'app_recovery_snapshots') rows.push(...request.postDataJSON())
      return route.fulfill({ json: [] })
    }
    if (table === 'app_state') return route.fulfill({ json: { data, updated_at: new Date(now).toISOString() } })
    if (table === 'app_recovery_snapshots') {
      const filter = url.searchParams.get('id')
      return route.fulfill({ json: filter ? rows.filter(row => filter.includes(row.id)) : rows.map(({ data: _, ...meta }) => meta) })
    }
    return route.fulfill({ json: [] })
  })

  for (let visit = 0; visit < 2; visit++) {
    await page.reload()
    await expect(page.getByRole('button', { name: 'History 58 workouts' })).toBeVisible()
    await page.getByRole('button', { name: /Settings Backups/ }).click()
    await page.getByRole('button', { name: /Recovery copies/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Recovery copies' })
    await expect(dialog).toContainText('Cloud synced')
    await expect(dialog).not.toContainText(/unreadable|paused|pending sync/i)
    await expect(dialog.getByRole('button', { name: /Before workout edit.*In account/ })).toHaveCount(3)
    await expect(dialog.getByRole('button', { name: /Automatic copy/ })).toContainText('In account')
    expect(writes).toEqual(['POST app_recovery_snapshots'])
    expect(rows).toHaveLength(4)
    expect(rows[3]).toMatchObject({ user_id: owner, id: pending.id, data_hash: pending.hash, data: { sessions: data.sessions } })
    const saved = await page.evaluate(async () => {
      const storage = await import('/src/workoutStorage.ts')
      const { getInitializedRecoveryStore } = await import('/src/recoveryStorage.ts')
      await storage.waitForWorkoutWrites()
      return { sessions: JSON.parse(storage.getWorkoutDataRaw()!).sessions, copies: getInitializedRecoveryStore()!.copies }
    })
    expect(saved.sessions).toEqual(data.sessions)
    expect(saved.copies).toHaveLength(4)
    for (const original of originals) expect(saved.copies.find(copy => copy.id === original.id)).toEqual(original)
  }
})
