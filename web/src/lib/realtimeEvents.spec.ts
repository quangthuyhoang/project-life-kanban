// Tests for the payload checks: what is incomplete or doubtful is never taken for a row.
import { describe, expect, it } from 'vitest'
import { parseCard, parseChange } from '@/lib/realtimeEvents'
import { makeFullCard } from '@/stores/board.fixtures'

const payload = { eventType: 'UPDATE', new: { id: 'a' }, old: { id: 'a' }, errors: null }

describe('parseChange', () => {
  it('reads an event', () => {
    expect(parseChange(payload)).toEqual({ type: 'UPDATE', row: { id: 'a' }, old: { id: 'a' } })
  })

  it.each([
    null,
    'text',
    {},
    { ...payload, eventType: 'TRUNCATE' },
    { ...payload, errors: ['Error 413: Payload Too Large'] },
    { ...payload, errors: 'Error 401' },
  ])('refuses %j', (value) => {
    expect(parseChange(value)).toBeNull()
  })
})

describe('parseCard', () => {
  const card = { ...makeFullCard() }

  it('takes a complete row', () => {
    expect(parseCard(card)).toEqual(card)
  })

  it.each(Object.keys(card))('refuses a row without %s', (column) => {
    const partial: Record<string, unknown> = { ...card }
    delete partial[column]
    expect(parseCard(partial)).toBeNull()
  })

  it.each([
    { version: '2' },
    { position: NaN },
    { title: null },
    { critical: 'yes' },
    { source: 'fax' },
    { due_at: 5 },
  ])('refuses %j', (wrong) => {
    expect(parseCard({ ...card, ...wrong })).toBeNull()
  })
})
