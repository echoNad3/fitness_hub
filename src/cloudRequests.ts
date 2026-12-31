export async function timedCloudFetch(input: RequestInfo | URL, init?: RequestInit, timeoutMs = 12_000): Promise<Response> {
  const controller = new AbortController()
  const source = init?.signal ?? (input instanceof Request ? input.signal : undefined)
  const abort = () => controller.abort(source?.reason)
  if (source?.aborted) abort()
  else source?.addEventListener('abort', abort, { once: true })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    const response = await fetch(input, { ...init, signal: controller.signal })
    // Include body download in the deadline; fetch alone resolves as soon as headers arrive.
    const body = await response.arrayBuffer()
    return new Response([204, 205, 304].includes(response.status) ? null : body, {
      status: response.status, statusText: response.statusText, headers: response.headers,
    })
  } catch (error) {
    if (timedOut) throw new Error('Cloud request timed out. Retry sync.')
    throw error
  } finally {
    clearTimeout(timer)
    source?.removeEventListener('abort', abort)
  }
}

export function retryDelay(header: string | null, now: number): number {
  const value = header?.trim() ?? ''
  const wait = /^\d+$/.test(value) ? Number(value) * 1000
    : value.endsWith(' GMT') ? Date.parse(value) - now : NaN
  return Number.isSafeInteger(wait) && wait > 0 ? wait : 60_000
}

function failure(status: number, message: string) {
  return new Response(JSON.stringify({ message }), { status, headers: { 'Content-Type': 'application/json' } })
}

// One retry budget for workout and recovery reads. Auth has a separate lifecycle,
// so even a long server cooldown cannot prevent signing out. Never replay a mutation.
export function createSyncTransport(
  send: typeof fetch = timedCloudFetch,
  clock = () => Date.now(),
  pause = () => new Promise<void>(resolve => setTimeout(resolve, 750)),
) {
  let until = 0
  const resumeAt = () => until > clock() ? until : 0
  const request: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!new URL(url).pathname.startsWith('/rest/v1/')) return send(input, init)
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
    const safeRead = method === 'GET' || method === 'HEAD'
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
      if (resumeAt()) return failure(429, 'Cloud busy.')
      let response: Response
      try {
        response = await send(input, init)
      } catch (error) {
        if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
        if (error instanceof Error && error.message.includes('timed out')) return failure(504, error.message)
        if (safeRead && !attempt && globalThis.navigator?.onLine !== false) {
          await pause()
          continue
        }
        return failure(503, globalThis.navigator?.onLine === false
          ? 'No internet connection. Sync will retry when you reconnect.'
          : 'Could not reach the server. Check your connection and retry sync.')
      }
      const after = response.headers.get('Retry-After')
      if (response.status === 429 || (response.status === 503 && after !== null)) {
        const now = clock()
        until = Math.max(until, now + retryDelay(after, now))
        return failure(429, 'Cloud busy.')
      }
      if (response.status === 401 || response.status === 403) {
        return failure(response.status, 'Access denied. Sign out and sign in again.')
      }
      if (response.status === 503 || response.status === 520) {
        if (!attempt && safeRead) {
          await pause()
          continue
        }
        return failure(response.status, 'Server unavailable. Retry sync later.')
      }
      if (!response.ok) {
        // A server error may echo a row or a user's email. Only the duplicate
        // key code is needed to retry a conflicting first insert safely.
        if (response.status === 409 && (await response.json().catch(() => null))?.code === '23505') {
          return new Response(JSON.stringify({ code: '23505', message: 'Account data changed.' }), { status: 409 })
        }
        return failure(response.status, 'The server could not complete sync. Retry later.')
      }
      return response
    }
  }
  return { fetch: request, resumeAt }
}

export const syncTransport = createSyncTransport()
