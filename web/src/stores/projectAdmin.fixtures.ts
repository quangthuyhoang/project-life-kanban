// Test fixtures for project and column writes: what the API answers with.
import { PROJECT_ID } from '@/stores/board.fixtures'
import type { Column, Project } from '@/api/types'

export function makeProjectOut(overrides: Partial<Project> = {}): Project {
  return {
    id: PROJECT_ID,
    name: 'House',
    kind: 'personal',
    color: '#6366f1',
    icon: null,
    is_private_inbox: false,
    archived_at: null,
    created_by: 'u1',
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  }
}

export function makeColumnOut(overrides: Partial<Column> = {}): Column {
  return {
    id: 'todo',
    project_id: PROJECT_ID,
    name: 'To do',
    slug: 'to-do',
    category: 'todo',
    position: 2000,
    wip_limit: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  }
}
