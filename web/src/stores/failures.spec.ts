// Tests for the store of failures nothing else shows: what is kept, merged, taken over and retried.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const db = await vi.hoisted(async () => (await import('@/stores/board.fixtures')).createFakeDb())
vi.mock('@/lib/supabase', () => ({ supabase: db }))
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  createCard: vi.fn(),
  createProject: vi.fn(),
  createColumn: vi.fn(),
}))

import { ApiError, createCard, createColumn, createProject } from '@/api/client'
import { toDraft } from '@/lib/cardForm'
import { useAuthStore } from '@/stores/auth'
import { useFailuresStore, type NewFailure } from '@/stores/failures'
import { makeFullCard, PROJECT_ID } from '@/stores/board.fixtures'
import { makeColumnOut, makeProjectOut } from '@/stores/projectAdmin.fixtures'

const offline = new ApiError(0, 'Network error')
const add: NewFailure = {
  kind: 'add',
  projectId: PROJECT_ID,
  columnId: 'todo',
  cardId: '11111111-2222-4333-8444-555555555555',
  title: 'Buy milk',
  message: 'Could not add “Buy milk”.',
}

/** A failed save of `changes` typed over `card`. */
function save(changes: object, card = makeFullCard()): NewFailure {
  const draft = { ...toDraft(card, 'UTC'), ...changes }
  return { kind: 'save', projectId: PROJECT_ID, card, draft, timeZone: 'UTC', message: 'no' }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  db.reset()
  Object.assign(useAuthStore(), { session: { user: { id: 'u1' } } })
})

describe('keeping failures', () => {
  it('keeps each thing that failed once, until it is dismissed', () => {
    const failures = useFailuresStore()
    const move = { kind: 'card', projectId: PROJECT_ID, cardId: 'c1' } as const
    failures.report({ ...move, message: 'Could not move.' })
    failures.report({ ...move, message: 'Could not move.' })
    failures.report({ ...move, message: 'Could not complete.' })
    expect(failures.list.map((failure) => failure.message)).toEqual([
      'Could not move.',
      'Could not complete.',
    ])
    failures.dismiss(failures.list[0]!.key)
    expect(failures.list.map((failure) => failure.message)).toEqual(['Could not complete.'])
  })

  it('keeps the text of both when two saves of one card fail', () => {
    const failures = useFailuresStore()
    failures.report(save({ title: 'First title', notes: 'First notes' }))
    failures.report(save({ notes: 'Later notes' }, makeFullCard({ version: 2, priority: 3 })))
    expect(failures.list).toHaveLength(1)
    expect(failures.takeUnsaved(makeFullCard().id)?.draft).toMatchObject({
      title: 'First title',
      notes: 'Later notes',
      priority: 3,
    })
    expect(failures.list).toEqual([])
  })

  it('hands an add over only for the same title in the same column', () => {
    const failures = useFailuresStore()
    failures.report(add)
    expect(failures.takeAdd('done', 'Buy milk')).toBeNull()
    expect(failures.takeAdd('todo', 'Buy bread')).toBeNull()
    expect(failures.takeAdd('todo', 'Buy milk')).toBe(add.kind === 'add' && add.cardId)
    expect(failures.list).toEqual([])
  })
})

describe('trying again', () => {
  it('keeps the failure, with the new reason, when it fails again', async () => {
    const failures = useFailuresStore()
    failures.report(add)
    vi.mocked(createCard).mockRejectedValue(new ApiError(503, 'busy'))
    const key = failures.list[0]!.key
    await expect(failures.retry(key)).resolves.toBe(false)
    expect(failures.list).toMatchObject([{ key, cardId: add.kind === 'add' && add.cardId }])
    expect(failures.list[0]?.message).toContain('The server is having trouble.')
  })

  it('takes a new card id when the old one is held by another card', async () => {
    const failures = useFailuresStore()
    failures.report(add)
    vi.mocked(createCard).mockRejectedValue(new ApiError(409, 'taken', { code: 'id_unavailable' }))
    await failures.retry(failures.list[0]!.key)
    expect(failures.list[0]).not.toMatchObject({ cardId: add.kind === 'add' && add.cardId })
  })

  it('sends one at a time, and neither hands over nor forgets it meanwhile', async () => {
    const failures = useFailuresStore()
    failures.report(add)
    vi.mocked(createCard).mockReturnValue(new Promise(() => undefined))
    const key = failures.list[0]!.key
    failures.retry(key).catch(() => undefined)
    await failures.retry(key)
    expect(failures.retrying.has(key)).toBe(true)
    expect(failures.takeAdd('todo', 'Buy milk')).toBeNull()
    await vi.waitFor(() => expect(createCard).toHaveBeenCalledTimes(1))
  })

  it.each([
    [
      'project',
      { kind: 'new-project', body: { name: 'Shed', template: 'family' }, message: 'no' },
      () => vi.mocked(createProject),
    ],
    [
      'column',
      {
        kind: 'new-column',
        projectId: PROJECT_ID,
        body: { name: 'Later', category: 'todo' },
        message: 'no',
      },
      () => vi.mocked(createColumn),
    ],
  ] as const)('creates the %s again and drops the failure', async (_name, failure, mock) => {
    vi.mocked(createProject).mockResolvedValue(makeProjectOut({ name: 'Shed' }))
    vi.mocked(createColumn).mockResolvedValue(makeColumnOut({ name: 'Later' }))
    const failures = useFailuresStore()
    failures.report(failure)
    await expect(failures.retry(failures.list[0]!.key)).resolves.toBe(true)
    expect(mock()).toHaveBeenCalledTimes(1)
    expect(failures.list).toEqual([])
  })

  it('says why a create failed again', async () => {
    vi.mocked(createProject).mockRejectedValue(offline)
    const failures = useFailuresStore()
    failures.report({
      kind: 'new-project',
      body: { name: 'Shed', template: 'family' },
      message: '',
    })
    await failures.retry(failures.list[0]!.key)
    expect(failures.list[0]?.message).toContain('Creating “Shed”: The server did not answer')
  })
})
