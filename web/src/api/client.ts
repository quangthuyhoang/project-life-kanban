// The single HTTP client for FastAPI: bearer auth, 401 refresh-and-retry, error mapping, /health.
// An authenticated request is bound to the user who started it: it is never sent, retried or
// recorded in the server status once somebody else (or nobody) is signed in.
import { config } from '@/config'
import { within } from '@/lib/timeout'
import { router } from '@/router'
import { useAuthStore, type Credentials } from '@/stores/auth'
import { useServerStatusStore } from '@/stores/serverStatus'
import type {
  Card,
  CardCreate,
  CardUpdate,
  Column,
  ColumnCreate,
  ColumnUpdate,
  Comment,
  CommentCreate,
  CommentUpdate,
  Me,
  Project,
  ProjectCreate,
  ProjectUpdate,
  TodayCard,
  TodayItem,
  TodayPin,
} from '@/api/types'

/** What the UI shows about the server: reachable, reachable but unhealthy, or unreachable. */
export type ServerStatus = 'online' | 'degraded' | 'offline'

const HEALTH_TIMEOUT_MS = 5_000
// A home computer that is asleep, or a connection that has silently died, gives no answer at all.
// A write takes milliseconds, so this only has to outlast a slow mobile network and a server that
// is still waking; after it the user is told, rather than left looking at a change that isn't saved.
export const REQUEST_TIMEOUT_MS = 20_000
// Judging an answer must not wait on the session: a renewal that gets no reply never ends, and
// this check runs outside the request's deadline.
export const SESSION_CHECK_MS = 1_000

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

/**
 * The user who started the request signed out or was replaced, so it was abandoned. Not an
 * ApiError: there is nothing for the caller to report to whoever is here now.
 */
export class UserChangedError extends Error {
  constructor() {
    super('Request abandoned: the signed-in user changed')
    this.name = 'UserChangedError'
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
 * The token to send for `userId`. Both the session it comes from and the auth store are checked:
 * either can learn of a new user first.
 */
async function tokenFor(userId: string | undefined): Promise<string> {
  const auth = useAuthStore()
  const live = await auth.getCredentials()
  if (live.status === 'network') throw new ApiError(0, 'Network error')
  if (live.status === 'none' || live.userId !== userId || auth.user?.id !== userId) {
    throw new UserChangedError()
  }
  return live.token
}

/**
 * Like `tokenFor`, but for judging an answer: being unable to read the session, or to read it in
 * time, is not a change.
 */
async function isStillUser(userId: string | undefined): Promise<boolean> {
  const auth = useAuthStore()
  const live = await within(SESSION_CHECK_MS, auth.getCredentials()).catch((): Credentials => ({
    status: 'network',
  }))
  if (live.status === 'none' || (live.status === 'ok' && live.userId !== userId)) return false
  return auth.user?.id === userId
}

/**
 * Sends once; on 401 refreshes the session and retries exactly once. Signs out only when the
 * refresh itself is rejected; a 401 after a good refresh means the server rejected a valid session.
 */
async function sendAuthenticated(
  path: string,
  init: RequestInit,
  userId: string | undefined,
): Promise<Response> {
  const first = await send(path, await tokenFor(userId), init)
  if (first.status !== 401) return first

  // A refresh acts on whichever session is live, so make sure it is still this user's.
  await tokenFor(userId)
  const refreshed = await useAuthStore().refreshAccessToken()
  if (refreshed.status === 'network') throw new ApiError(0, 'Network error')
  if (refreshed.status === 'invalid') {
    // Never sign out somebody who arrived during the refresh.
    await tokenFor(userId)
    return endSession()
  }

  const second = await send(path, await tokenFor(userId), init)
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

/**
 * Runs a request and keeps the server status in sync with how it went, unless the user changed
 * meanwhile. A late success still resolves; a late failure rejects as abandoned.
 */
async function tracked<T>(userId: string | undefined, request: () => Promise<T>): Promise<T> {
  const serverStatus = useServerStatusStore()
  try {
    const result = await request()
    if (await isStillUser(userId)) {
      serverStatus.report('online')
      serverStatus.setSessionRejected(false)
    }
    return result
  } catch (error) {
    if (!(await isStillUser(userId))) throw new UserChangedError()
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

type FieldChecks = Readonly<Record<string, (value: unknown) => boolean>>

function passes(value: unknown, checks: FieldChecks): boolean {
  if (typeof value !== 'object' || value === null) return false
  return Object.entries(checks).every(([key, check]) => check(Reflect.get(value, key)))
}

function isMe(value: unknown): value is Me {
  return passes(value, ME_FIELD_CHECKS)
}

/**
 * Runs `request` for at most REQUEST_TIMEOUT_MS, token refreshes and the response body included.
 * Past that it is aborted, so nothing is sent late, and rejects like a network failure.
 */
async function withDeadline<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: number | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = window.setTimeout(() => {
      controller.abort()
      reject(new ApiError(0, 'Timed out'))
    }, REQUEST_TIMEOUT_MS)
  })
  try {
    return await Promise.race([request(controller.signal), late])
  } finally {
    window.clearTimeout(timer)
  }
}

/**
 * Authenticated request to FastAPI. The body is validated by `parse` (which must throw on a bad
 * shape); a 204 or empty body is passed to it as `undefined`. Rejects with `UserChangedError` if
 * the user who called it is no longer the one signed in.
 */
export function apiFetch<T>(
  path: string,
  init: RequestInit,
  parse: (value: unknown) => T,
): Promise<T> {
  // Read now, while the caller's user is certainly the current one.
  const userId = useAuthStore().user?.id
  return tracked(userId, () =>
    withDeadline(async (signal) => {
      const response = await sendAuthenticated(path, { ...init, signal }, userId)
      if (!response.ok) throw await toApiError(response)
      return parse(response.status === 204 ? undefined : await readJson(response))
    }),
  )
}

function parseMe(value: unknown): Me {
  if (!isMe(value)) throw new ApiError(200, 'Unexpected response')
  return value
}

/** GET /api/me: the signed-in user's profile. 404 means the profile row is missing. */
export function getMe(): Promise<Me> {
  return apiFetch('/api/me', { method: 'GET' }, parseMe)
}

// As ME_FIELD_CHECKS: one check per field of `Card`.
const isString = (v: unknown): boolean => typeof v === 'string'
const isNumber = (v: unknown): boolean => typeof v === 'number'
const isNullableString = (v: unknown): boolean => v === null || typeof v === 'string'
const CARD_FIELD_CHECKS = {
  id: isString,
  project_id: isString,
  column_id: isString,
  title: isString,
  body_md: isString,
  position: isNumber,
  priority: isNumber,
  due_at: isNullableString,
  start_at: isNullableString,
  assignee_id: isNullableString,
  critical: (v) => typeof v === 'boolean',
  critical_reason: isNullableString,
  source: isString,
  external_ref: isNullableString,
  external_url: isNullableString,
  version: isNumber,
  created_by: isNullableString,
  completed_at: isNullableString,
  created_at: isString,
  updated_at: isString,
} satisfies Record<keyof Card, (value: unknown) => boolean>

function isCard(value: unknown): value is Card {
  return passes(value, CARD_FIELD_CHECKS)
}

function parseCard(value: unknown): Card {
  if (!isCard(value)) throw new ApiError(200, 'Unexpected response')
  return value
}

function cardFetch(path: string, method: 'POST' | 'PATCH', body: object): Promise<Card> {
  return apiFetch(path, { method, body: JSON.stringify(body) }, parseCard)
}

export function createCard(projectId: string, body: CardCreate): Promise<Card> {
  return cardFetch(`/api/projects/${encodeURIComponent(projectId)}/cards`, 'POST', body)
}

/** Edits and/or moves a card; `body.version` is the version the change is based on. */
export function updateCard(cardId: string, body: CardUpdate): Promise<Card> {
  return cardFetch(`/api/cards/${encodeURIComponent(cardId)}`, 'PATCH', body)
}

export function completeCard(cardId: string, version: number): Promise<Card> {
  return cardFetch(`/api/cards/${encodeURIComponent(cardId)}/complete`, 'POST', { version })
}

const PROJECT_FIELD_CHECKS = {
  id: isString,
  name: isString,
  kind: isString,
  color: isString,
  icon: isNullableString,
  is_private_inbox: (v) => typeof v === 'boolean',
  archived_at: isNullableString,
  created_by: isNullableString,
  created_at: isString,
  updated_at: isString,
} satisfies Record<keyof Project, (value: unknown) => boolean>

const COLUMN_FIELD_CHECKS = {
  id: isString,
  project_id: isString,
  name: isString,
  slug: isString,
  category: isString,
  position: isNumber,
  wip_limit: (v) => v === null || isNumber(v),
  created_at: isString,
  updated_at: isString,
} satisfies Record<keyof Column, (value: unknown) => boolean>

function isProject(value: unknown): value is Project {
  return passes(value, PROJECT_FIELD_CHECKS)
}

function isColumn(value: unknown): value is Column {
  return passes(value, COLUMN_FIELD_CHECKS)
}

function parseProject(value: unknown): Project {
  if (!isProject(value)) throw new ApiError(200, 'Unexpected response')
  return value
}

function parseColumn(value: unknown): Column {
  if (!isColumn(value)) throw new ApiError(200, 'Unexpected response')
  return value
}

export function createProject(body: ProjectCreate): Promise<Project> {
  return apiFetch('/api/projects', { method: 'POST', body: JSON.stringify(body) }, parseProject)
}

export function updateProject(projectId: string, body: ProjectUpdate): Promise<Project> {
  const path = `/api/projects/${encodeURIComponent(projectId)}`
  return apiFetch(path, { method: 'PATCH', body: JSON.stringify(body) }, parseProject)
}

export function createColumn(projectId: string, body: ColumnCreate): Promise<Column> {
  const path = `/api/projects/${encodeURIComponent(projectId)}/columns`
  return apiFetch(path, { method: 'POST', body: JSON.stringify(body) }, parseColumn)
}

export function updateColumn(columnId: string, body: ColumnUpdate): Promise<Column> {
  const path = `/api/columns/${encodeURIComponent(columnId)}`
  return apiFetch(path, { method: 'PATCH', body: JSON.stringify(body) }, parseColumn)
}

const COMMENT_FIELD_CHECKS = {
  id: isString,
  project_id: isString,
  card_id: isString,
  author_type: isString,
  author_id: isNullableString,
  kind: isString,
  body: isString,
  created_at: isString,
  updated_at: isString,
} satisfies Record<keyof Comment, (value: unknown) => boolean>

function isComment(value: unknown): value is Comment {
  return passes(value, COMMENT_FIELD_CHECKS)
}

function parseComment(value: unknown): Comment {
  if (!isComment(value)) throw new ApiError(200, 'Unexpected response')
  return value
}

/** Sending the same `body.id` again returns the note the first call made. */
export function createComment(cardId: string, body: CommentCreate): Promise<Comment> {
  const path = `/api/cards/${encodeURIComponent(cardId)}/comments`
  return apiFetch(path, { method: 'POST', body: JSON.stringify(body) }, parseComment)
}

/** Changes the text of one's own note. */
export function updateComment(commentId: string, body: CommentUpdate): Promise<Comment> {
  const path = `/api/comments/${encodeURIComponent(commentId)}`
  return apiFetch(path, { method: 'PATCH', body: JSON.stringify(body) }, parseComment)
}

const TODAY_ITEM_FIELD_CHECKS = {
  card_id: isString,
  day: isString,
  rank: isNumber,
  done_at: isNullableString,
} satisfies Record<keyof TodayItem, (value: unknown) => boolean>

function isTodayItem(value: unknown): value is TodayItem {
  return passes(value, TODAY_ITEM_FIELD_CHECKS)
}

function parseTodayItem(value: unknown): TodayItem {
  if (!isTodayItem(value)) throw new ApiError(200, 'Unexpected response')
  return value
}

function parseTodayCard(value: unknown): TodayCard {
  if (typeof value !== 'object' || value === null) throw new ApiError(200, 'Unexpected response')
  return {
    item: parseTodayItem(Reflect.get(value, 'item')),
    card: parseCard(Reflect.get(value, 'card')),
  }
}

const todayPath = (day: string, cardId: string): string =>
  `/api/today/items/${encodeURIComponent(day)}/${encodeURIComponent(cardId)}`

/** Pins a card to a day, or re-ranks it. */
export function pinToday(body: TodayPin): Promise<TodayItem> {
  const init = { method: 'POST', body: JSON.stringify(body) }
  return apiFetch('/api/today/items', init, parseTodayItem)
}

/** Takes a card off a day, with its unfinished pins of earlier days. */
export function unpinToday(day: string, cardId: string): Promise<void> {
  return apiFetch(todayPath(day, cardId), { method: 'DELETE' }, () => undefined)
}

/** `rank` places the pin that "done" makes or checks off; without one the server picks. */
export function finishToday(
  day: string,
  cardId: string,
  version: number,
  rank: number | null = null,
): Promise<TodayCard> {
  const init = { method: 'POST', body: JSON.stringify({ version, ...(rank !== null && { rank }) }) }
  return apiFetch(`${todayPath(day, cardId)}/done`, init, parseTodayCard)
}

export function moveToTomorrow(day: string, cardId: string, version: number): Promise<TodayCard> {
  const init = { method: 'POST', body: JSON.stringify({ version }) }
  return apiFetch(`${todayPath(day, cardId)}/tomorrow`, init, parseTodayCard)
}

/** The `code` of a domain error (`version_conflict`, `forbidden`...), or null. */
export function apiErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null
  const { detail } = error
  if (typeof detail !== 'object' || detail === null) return null
  const code: unknown = Reflect.get(detail, 'code')
  return typeof code === 'string' ? code : null
}

const WRITE_ERRORS: Readonly<Record<string, string>> = {
  version_conflict: 'This card was changed somewhere else, so your change was not saved.',
  // For a change to a card: an add says its own (stores/cardWrites.ts), and so do projects and
  // columns (stores/projectAdmin.ts).
  forbidden: 'You are not allowed to do that now. The card may have been moved.',
  not_found: 'This card or project is gone, or you no longer have access to it.',
  invalid_column: 'That column is no longer part of this project.',
  invalid_assignee: 'That person is no longer a member of this project.',
  no_columns: 'This project has no columns to add a card to.',
  no_done_column: 'This project has no Done column.',
  project_archived: 'This project is archived. Nothing was saved.',
  id_unavailable: 'That card could not be added. Try again.',
}

/** A sentence for the user about a failed card write. */
export function describeWriteError(error: unknown): string {
  const known = WRITE_ERRORS[apiErrorCode(error) ?? '']
  if (known) return known
  if (!(error instanceof ApiError)) return 'Something went wrong. Your change was not saved.'
  // No answer: the server may or may not have acted before the connection dropped.
  if (error.status === 0) return 'Could not reach the server, so this may not have been saved.'
  if (error.status === 401) return 'The server did not accept your sign-in. Nothing was saved.'
  if (error.status === 503) return 'The server is having trouble. Nothing was saved.'
  return 'The server did not accept that change.'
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
