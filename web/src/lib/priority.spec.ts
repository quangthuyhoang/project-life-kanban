// Tests for priorityLabel: the four database values and anything else.
import { describe, expect, it } from 'vitest'
import { priorityLabel } from '@/lib/priority'

describe('priorityLabel', () => {
  it('names priorities 1 to 3 and nothing else', () => {
    expect([0, 1, 2, 3, 4, -1].map(priorityLabel)).toEqual([
      null,
      'Low',
      'Medium',
      'High',
      null,
      null,
    ])
  })
})
