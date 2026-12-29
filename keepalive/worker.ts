import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../src/cloudConfig.ts'

// HEAD asks PostgREST for an exact count under the anonymous role, never row contents.
const endpoint = SUPABASE_URL + '/rest/v1/app_state?select=user_id&limit=1'
const delays = [0, 2_000, 10_000, 30_000]

async function checkDatabase(): Promise<number> {
  const response = await fetch(endpoint, {
    method: 'HEAD',
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      'Cache-Control': 'no-cache',
      Prefer: 'count=exact',
    },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
  })

  if (response.status !== 200 && response.status !== 206) {
    throw new Error('HTTP ' + response.status)
  }
  if (response.headers.get('content-range') !== '*/0') {
    throw new Error('Expected zero visible rows for the anonymous role')
  }
  return response.status
}

export default {
  async scheduled(): Promise<void> {
    for (const [attempt, delay] of delays.entries()) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay))
      try {
        const status = await checkDatabase()
        console.log({ message: 'fitness-hub-keepalive-ok', status, attempts: attempt + 1 })
        return
      } catch (error) {
        if (attempt === delays.length - 1) throw error
      }
    }
  },
}
