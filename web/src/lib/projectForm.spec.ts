// Tests for the project forms' request bodies.
import { describe, expect, it } from 'vitest'
import { projectChanges, rebaseProjectDraft } from '@/lib/projectForm'

const base = { name: 'House', color: '#6366f1', icon: '🏠' }

describe('projectChanges', () => {
  it('sends only what changed, trimmed', () => {
    expect(projectChanges({ ...base, name: ' Home ' }, base)).toEqual({ name: 'Home' })
    expect(projectChanges(base, base)).toEqual({})
  })

  it('sends null for an emptied icon', () => {
    expect(projectChanges({ ...base, icon: '  ' }, base)).toEqual({ icon: null })
    expect(projectChanges({ ...base, icon: '' }, { ...base, icon: '' })).toEqual({})
  })

  it('never sends a blank name', () => {
    expect(projectChanges({ ...base, name: '  ' }, base)).toEqual({})
  })
})

describe('rebaseProjectDraft', () => {
  it('follows newer values except where the user typed', () => {
    const next = { name: 'Theirs', color: '#dc2626', icon: '' }
    expect(rebaseProjectDraft({ ...base, name: 'Mine' }, base, next)).toEqual({
      ...next,
      name: 'Mine',
    })
  })
})
