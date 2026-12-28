// Projects store: the projects the user can see, archived ones apart, read from Supabase under RLS.
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { supabase } from '@/lib/supabase'
import { LIST_TIMEOUT_MS, within } from '@/lib/timeout'
import { useAuthStore } from '@/stores/auth'
import type { Project, Tables } from '@/api/types'

export type ProjectSummary = Pick<
  Tables<'projects'>,
  'id' | 'name' | 'color' | 'icon' | 'kind' | 'is_private_inbox' | 'archived_at'
> & {
  /** Whether the signed-in user owns it. */
  readonly isOwner: boolean
}

export type ProjectsState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: string }
  | {
      readonly status: 'ready'
      readonly data: readonly ProjectSummary[]
      readonly archived: readonly ProjectSummary[]
    }

/** The Life Inbox first, then by name. */
function inListOrder(a: ProjectSummary, b: ProjectSummary): number {
  if (a.is_private_inbox !== b.is_private_inbox) return a.is_private_inbox ? -1 : 1
  return a.name.localeCompare(b.name)
}

function toState(all: readonly ProjectSummary[]): ProjectsState {
  return {
    status: 'ready',
    data: all.filter((project) => project.archived_at === null),
    archived: all.filter((project) => project.archived_at !== null),
  }
}

export const useProjectsStore = defineStore('projects', () => {
  const auth = useAuthStore()
  const state = ref<ProjectsState>({ status: 'loading' })
  const loadedAt = ref<Date | null>(null)
  // Only the newest load may write, so one started before a change can't undo it.
  let latestRequest = 0

  /** Fetches or refreshes without going back to loading. False means it failed. */
  async function load(): Promise<boolean> {
    const request = ++latestRequest
    try {
      const { data, error } = await within(
        LIST_TIMEOUT_MS,
        supabase
          .from('projects')
          .select(
            'id, name, color, icon, kind, is_private_inbox, archived_at, project_members(user_id, role)',
          )
          .order('is_private_inbox', { ascending: false })
          .order('name'),
      )
      if (error) throw error
      if (request !== latestRequest) return true
      const userId = auth.user?.id
      loadedAt.value = new Date()
      state.value = toState(
        data.map(({ project_members: members, ...project }) => ({
          ...project,
          isOwner: members.some((member) => member.user_id === userId && member.role === 'owner'),
        })),
      )
      return true
    } catch {
      if (request !== latestRequest) return true
      // Keep what we already show (offline read-only), even if another load delivered it while
      // this one was out; only a screen without a list becomes an error.
      if (state.value.status !== 'ready') {
        state.value = { status: 'error', error: 'Could not load your projects.' }
      }
      return false
    }
  }

  /** Loads again after an error, showing the loading state since the user asked for it. */
  async function retry(): Promise<void> {
    if (state.value.status === 'error') state.value = { status: 'loading' }
    await load()
  }

  /** Takes in a project the server returned from a write, then reads the list again. */
  function accept(saved: Project): void {
    const current = state.value
    if (current.status === 'ready') {
      const all = [...current.data, ...current.archived]
      const known = all.find((project) => project.id === saved.id)
      const { id, name, color, icon, is_private_inbox, archived_at } = saved
      // A project we didn't know of is one the user just created, and so owns.
      const next: ProjectSummary = {
        ...{ id, name, color, icon, is_private_inbox, archived_at },
        kind: saved.kind,
        isOwner: known?.isOwner ?? true,
      }
      state.value = toState([...all.filter((project) => project.id !== id), next].sort(inListOrder))
    }
    load().catch(() => undefined)
  }

  return { state, loadedAt, load, retry, accept }
})
