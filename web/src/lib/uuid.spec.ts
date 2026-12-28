// Tests for the generated ids.
import { describe, expect, it } from 'vitest'
import { isUuid, newUuid } from '@/lib/uuid'

describe('newUuid', () => {
  it('makes distinct version 4 ids', () => {
    const ids = Array.from({ length: 100 }, newUuid)
    expect(new Set(ids).size).toBe(100)
    for (const id of ids) {
      expect(isUuid(id)).toBe(true)
      expect(id).toMatch(/^.{14}4.{4}[89ab]/)
    }
  })
})
