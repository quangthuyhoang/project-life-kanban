// The single HTTP client for FastAPI: bearer auth, 401 refresh-and-retry, error mapping, /health.
import { config } from '@/config'
import { router } from '@/router'
import { useAuthStore } from '@/stores/auth'
import { useServerStatusStore } from '@/stores/serverStatus'
import type { Me } from '@/api/types'

/** What the UI shows about the server: reachable, reachable but unhealthy, or unreachable. */
export type ServerStatus = 'online' | 'degraded' | 'offline'

const HEALTH_TIMEOUT_MS = 5_000

/** status 0 means the network failed; 401 means the session is unusable; 503 means retry later. */
export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

function urlFor(path: string): string {
  return config.apiBaseUrl.replace(/\/+$/, '') + path
}

async function send(path: string, token: string | null, signal?: AbortSignal): Promise<Response> {
  const headers = new Headers({ Accept: 'application/json' })
  if (token) headers.set('Authorization', `Bearer ${token}`)
  try {
    return await fetch(urlFor(path), { headers, signal })
  } catch {
    throw new ApiError(0, 'Network error')
  }
}

async function endSession(): Promise<never> {
  await useAuthStore().signOut()
  // Keep the current path so the user lands back here after signing in again.
  await router.replace({ name: 'sign-in', query: { redirect: router.currentRoute.value.fullPath } })
  throw new ApiError(401, 'Session expired')
}

/** Sends once; on 401 refreshes the session and retries exactly once, then signs out. */
async function sendAuthenticated(path: string): Promise<Response> {
  const auth = useAuthStore()
  const first = await send(path, await auth.getAccessToken())
  if (first.status !== 401) return first

  const refreshed = await auth.refreshAccessToken()
  if (refreshed.status === 'network') throw new ApiError(0, 'Network error')
  if (refreshed.status === 'invalid') return endSession()

  const second = await send(path, refreshed.token)
  return second.status === 401 ? endSession() : second
}

function toApiError(response: Response): ApiError {
  return new ApiError(response.status, `Request failed with status ${response.status}`)
}

/** Runs a request and keeps the server status in sync with how it went. */
async function tracked<T>(request: () => Promise<T>): Promise<T> {
  const serverStatus = useServerStatusStore()
  try {
    const result = await request()
    serverStatus.report('online')
    return result
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 503) serverStatus.report('degraded')
      if (error.status === 0) serverStatus.report('offline')
    }
    throw error
  }
}

function isMe(value: unknown): value is Me {
  if (typeof value !== 'object' || value === null) return false
  return (
    typeof Reflect.get(value, 'id') === 'string' &&
    typeof Reflect.get(value, 'display_name') === 'string' &&
    typeof Reflect.get(value, 'timezone') === 'string'
  )
}

/** GET /api/me: the signed-in user's profile. 404 means the profile row is missing. */
export function getMe(): Promise<Me> {
  return tracked(async () => {
    const response = await sendAuthenticated('/api/me')
    if (!response.ok) throw toApiError(response)
    const body: unknown = await response.json().catch(() => null)
    if (!isMe(body)) throw new ApiError(response.status, 'Unexpected response')
    return body
  })
}

/** GET /health without auth. Never throws: 200 online, 503 degraded, anything else offline. */
export async function getHealth(): Promise<ServerStatus> {
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS)
  try {
    const response = await send('/health', null, controller.signal)
    if (response.ok) return 'online'
    return response.status === 503 ? 'degraded' : 'offline'
  } catch {
    return 'offline'
  } finally {
    window.clearTimeout(timer)
  }
}
