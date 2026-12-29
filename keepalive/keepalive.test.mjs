import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../src/cloudConfig.ts'
import worker from './worker.ts'

test('GitHub release workflows no longer schedule database reads or gap checks', () => {
  const workflows = new URL('../.github/workflows/', import.meta.url)
  const scheduled = readdirSync(workflows).filter(file => {
    if (!/\.ya?ml$/.test(file)) return false
    const yaml = readFileSync(new URL(file, workflows), 'utf8')
    return /^\s*schedule\s*:/m.test(yaml) && /supabase|keepalive/i.test(file + yaml)
  })
  assert.deepEqual(scheduled, [])
})

test('Cloudflare runs the keepalive every six hours without public routes', () => {
  const config = JSON.parse(readFileSync(new URL('./wrangler.jsonc', import.meta.url), 'utf8'))
  assert.deepEqual(config.triggers.crons, ['47 2,8,14,20 * * *'])
  assert.equal(config.workers_dev, false)
  assert.equal(config.preview_urls, false)
  assert.equal(config.routes?.length ?? 0, 0)
  assert.equal(config.route, undefined)
  assert.equal(config.observability.enabled, true)
  assert.equal(config.observability.head_sampling_rate, 1)
  assert.equal(worker.fetch, undefined)
  assert.equal(typeof worker.scheduled, 'function')
})

function setup(t, respond) {
  const mockFetch = t.mock.method(globalThis, 'fetch', respond)
  const log = t.mock.method(console, 'log', () => {})
  const delays = []
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    delays.push(ms)
    callback()
  })
  return { mockFetch, log, delays }
}

for (const status of [200, 206]) {
  test('an uncached anonymous HEAD with zero visible rows succeeds on ' + status, async t => {
    const { mockFetch, log, delays } = setup(t, async () =>
      new Response(null, { status, headers: { 'Content-Range': '*/0' } }))
    await worker.scheduled()
    assert.equal(mockFetch.mock.callCount(), 1)
    const [url, options] = mockFetch.mock.calls[0].arguments
    assert.equal(url, SUPABASE_URL + '/rest/v1/app_state?select=user_id&limit=1')
    assert.equal(options.method, 'HEAD')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
    assert.ok(options.signal instanceof AbortSignal)
    assert.deepEqual(options.headers, {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      'Cache-Control': 'no-cache',
      Prefer: 'count=exact',
    })
    assert.deepEqual(delays, [])
    assert.deepEqual(log.mock.calls[0].arguments, [{ message: 'fitness-hub-keepalive-ok', status, attempts: 1 }])
  })
}

test('timeouts and temporary failures recover with a fresh request and just one success', async t => {
  let call = 0
  const { mockFetch, log, delays } = setup(t, async () => {
    if (++call === 1) throw new DOMException('timeout', 'TimeoutError')
    if (call === 2) return new Response(null, { status: 503 })
    return new Response(null, { headers: { 'Content-Range': '*/0' } })
  })
  await worker.scheduled()
  assert.deepEqual(delays, [2000, 10000])
  assert.equal(new Set(mockFetch.mock.calls.map(c => c.arguments[1].signal)).size, 3)
  assert.equal(log.mock.callCount(), 1)
  assert.equal(log.mock.calls[0].arguments[0].attempts, 3)
})

for (const [status, range] of [[401, '*/0'], [429, '*/0'], [503, '*/0'], [200, '0-0/1'], [200, '*/*'], [200, null]]) {
  test('no success for HTTP ' + status + ' with range ' + range, async t => {
    const { mockFetch, log, delays } = setup(t, async () =>
      new Response(null, { status, headers: range ? { 'Content-Range': range } : {} }))
    await assert.rejects(worker.scheduled(), status === 200 ? /zero visible/ : new RegExp('HTTP ' + status))
    assert.equal(mockFetch.mock.callCount(), 4)
    assert.deepEqual(delays, [2000, 10000, 30000])
    assert.equal(log.mock.callCount(), 0)
  })
}
