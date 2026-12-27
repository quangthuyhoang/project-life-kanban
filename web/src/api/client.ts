// The single HTTP client for FastAPI: bearer auth, 401 refresh-and-retry, error mapping, /health.
import { config } from '@/config'
import { router } from '@/router'
import { useAuthStore } from '@/stores/auth'
import { useServerStatusStore } from '@/stores/serverStatus'
import type { Me } from '@/api/types'

/** What the UI shows about the server: reachable, reachable but unhealthy, or unreachable. */
export type ServerStatus = 'online' | 'degraded' | 'offline'

const HEALTH_TIMEOUT_MS = 5_000

/**
 * status 0 means the network failed; 401 means the session is unusable; 503 means retry later.
 * `detail` is FastAPI's `{"detail": ...}` payload when the error response had one.
 * `isSessionRejected` marks a 401 that came after GoTrue confirmed the session: the API disagrees
 * with GoTrue (server misconfiguration), so the user stays signed in.
 */
export class ApiError extends Error {
  readonly status: number
  readonly detail: unknown
  readonly isSessionRejected: boolean

  constructor(status: number, message: string, detail?: unknown, isSessionRejected = false) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
    this.isSessionRejected = isSessionRejected
  }
}

function urlFor(path: string): string {
  return config.apiBaseUrl.replace(/\/+$/, '') + path
}

async function send(path: string, token: string | null, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('Accept', 'application/json')
  if (init.body !== undefined && init.body !== null && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  if (token) headers.set('Authorization', `Bearer ${token}`)
  try {
    return await fetch(urlFor(path), { ...init, headers })
  } catch {
    throw new ApiError(0, 'Network error')
  }
}

async function endSession(): Promise<never> {
  await useAuthStore().signOut()
  // Keep the current path so the user lands back here after signing in again. App.vue may have
  // left for sign-in already; repeating it would make sign-in its own redirect target.
  const { name, fullPath } = router.currentRoute.value
  if (name !== 'sign-in') await router.replace({ name: 'sign-in', query: { redirect: fullPath } })
  throw new ApiError(401, 'Session expired')
}

/**
 * Sends once; on 401 refreshes the session and retries exactly once. Signs out only when the
 * refresh itself is rejected; a 401 after a good refresh means the server rejected a valid session.
 */
async function sendAuthenticated(path: string, init: RequestInit): Promise<Response> {
  const auth = useAuthStore()
  const first = await send(path, await auth.getAccessToken(), init)
  if (first.status !== 401) return first

  const refreshed = await auth.refreshAccessToken()
  if (refreshed.status === 'network') throw new ApiError(0, 'Network error')
  if (refreshed.status === 'invalid') return endSession()

  const second = await send(path, refreshed.token, init)
  if (second.status === 401) {
    throw new ApiError(401, 'Server rejected the session', undefined, true)
  }
  return second
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text().catch(() => '')
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

async function toApiError(response: Response): Promise<ApiError> {
  const body = await readJson(response)
  const detail = typeof body === 'object' && body !== null ? Reflect.get(body, 'detail') : undefined
  return new ApiError(response.status, `Request failed with status ${response.status}`, detail)
}

/** Runs a request and keeps the server status in sync with how it went. */
async function tracked<T>(request: () => Promise<T>): Promise<T> {
  const serverStatus = useServerStatusStore()
  try {
    const result = await request()
    serverStatus.report('online')
    serverStatus.setSessionRejected(false)
    return result
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 503) serverStatus.report('degraded')
      if (error.isSessionRejected) serverStatus.setSessionRejected(true)
      // Any other HTTP answer (404, 409, 422...) shows the API accepted our token.
      else if (error.status !== 0 && error.status !== 401 && error.status !== 503) {
        serverStatus.setSessionRejected(false)
      }
      if (error.status === 0) serverStatus.report('offline')
    }
    throw error
  }
}

// One check per field of `Me`: adding or renaming a field in the API schema fails typecheck here.
const ME_FIELD_CHECKS = {
  id: (v) => typeof v === 'string',
  email: (v) => v === null || typeof v === 'string',
  display_name: (v) => typeof v === 'string',
  avatar_url: (v) => v === null || typeof v === 'string',
  timezone: (v) => typeof v === 'string',
} satisfies Record<keyof Me, (value: unknown) => boolean>

function isMe(value: unknown): value is Me {
  if (typeof value !== 'object' || value === null) return false
  return Object.entries(ME_FIELD_CHECKS).every(([key, check]) => check(Reflect.get(value, key)))
}

/**
 * Authenticated request to FastAPI. The body is validated by `parse` (which must throw on a bad
 * shape); a 204 or empty body is passed to it as `undefined`.
 */
export function apiFetch<T>(
  path: string,
  init: RequestInit,
  parse: (value: unknown) => T,
): Promise<T> {
  return tracked(async () => {
    const response = await sendAuthenticated(path, init)
    if (!response.ok) throw await toApiError(response)
    return parse(response.status === 204 ? undefined : await readJson(response))
  })
}

function parseMe(value: unknown): Me {
  if (!isMe(value)) throw new ApiError(200, 'Unexpected response')
  return value
}

/** GET /api/me: the signed-in user's profile. 404 means the profile row is missing. */
export function getMe(): Promise<Me> {
  return apiFetch('/api/me', { method: 'GET' }, parseMe)
}

/** GET /health without auth. Never throws: 200 online, 503 degraded, anything else offline. */
export async function getHealth(): Promise<ServerStatus> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS)
  try {
    const response = await send('/health', null, { signal: controller.signal })
    if (response.ok) return 'online'
    return response.status === 503 ? 'degraded' : 'offline'
  } catch {
    return 'offline'
  } finally {
    window.clearTimeout(timer)
  }
}
