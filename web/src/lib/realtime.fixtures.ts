// Test fixture: the parts of the Supabase client that live channels use, driven by the test.
import { vi } from 'vitest'

export interface FakeBinding {
  readonly filter: { readonly event: string; readonly table: string; readonly filter?: string }
  readonly callback: (payload: unknown) => void
}

export interface FakeChannel {
  readonly topic: string
  state: 'closed' | 'joining' | 'joined' | 'leaving'
  readonly bindings: FakeBinding[]
  on: (type: string, filter: unknown, callback: (payload: unknown) => void) => FakeChannel
  subscribe: (callback: (status: string) => void) => FakeChannel
  /** The server accepts the join and says the database is streaming. */
  join: () => void
  /** The "streaming" message alone, as after a renewed token. */
  system: (status?: string) => void
  /** The join is accepted, but the database could not be subscribed to. */
  joinWithoutDatabase: () => void
  /** The server closes the channel. */
  serverClose: () => void
  /** A change to a row, delivered to the bindings that would get it. */
  emit: (
    table: string,
    type: 'INSERT' | 'UPDATE' | 'DELETE',
    row?: object,
    old?: object,
    errors?: unknown,
  ) => void
}

export function createFakeRealtime() {
  const all: FakeChannel[] = []
  const log: string[] = []

  function channel(topic: string): FakeChannel {
    let status: (value: string) => void = () => undefined
    let system: (payload: unknown) => void = () => undefined
    const made: FakeChannel = {
      topic,
      state: 'closed',
      bindings: [],
      on(type, filter, callback) {
        if (type === 'system') system = callback
        else made.bindings.push({ filter: filter as FakeBinding['filter'], callback })
        return made
      },
      subscribe(callback) {
        status = callback
        made.state = 'joining'
        log.push(`join ${topic}`)
        return made
      },
      join() {
        made.state = 'joined'
        status('SUBSCRIBED')
        made.system()
      },
      joinWithoutDatabase() {
        made.state = 'joined'
        status('SUBSCRIBED')
        made.system('error')
      },
      system(value = 'ok') {
        system({ extension: 'postgres_changes', status: value })
      },
      serverClose() {
        made.state = 'closed'
        status('CLOSED')
      },
      emit(table, type, row = {}, old = {}, errors = null) {
        const payload = { eventType: type, new: row, old, errors }
        for (const { filter, callback } of made.bindings) {
          if (filter.table !== table || (filter.event !== '*' && filter.event !== type)) continue
          // As Realtime does: a filter is matched against what the event carries.
          if (filter.filter !== undefined) {
            const [column = '', value = ''] = filter.filter.split('=eq.')
            const carried = type === 'DELETE' ? old : row
            if (!errors && Reflect.get(carried, column) !== value) continue
          }
          callback(payload)
        }
      },
    }
    all.push(made)
    return made
  }

  return {
    log,
    all,
    channel: vi.fn(channel),
    removeChannel: vi.fn(async (gone: FakeChannel) => {
      gone.state = 'leaving'
      log.push(`leave ${gone.topic}`)
      return 'ok'
    }),
    getChannels: () => all.filter((one) => one.state !== 'closed'),
    realtime: {
      setAuth: vi.fn(async () => undefined),
      disconnect: vi.fn(async () => {
        log.push('disconnect')
        return 'ok'
      }),
    },
    /** The channels joined and not left. */
    open: () => all.filter((one) => one.state === 'joining' || one.state === 'joined'),
    /** The one channel open; fails when there is none, or more than one. */
    only(): FakeChannel {
      const open = all.filter((one) => one.state === 'joining' || one.state === 'joined')
      const [first] = open
      if (!first || open.length > 1) throw new Error(`${open.length} channels open`)
      return first
    },
    reset(): void {
      all.length = 0
      log.length = 0
    },
  }
}
