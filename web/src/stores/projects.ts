// Projects store: the projects the user can see, read from Supabase under RLS.
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { supabase } from '@/lib/supabase'
import type { Tables } from '@/api/types'

export type ProjectSummary = Pick<
  Tables<'projects'>,
  'id' | 'name' | 'color' | 'icon' | 'kind' | 'is_private_inbox'
>

export type ProjectsState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: string }
  | { readonly status: 'ready'; readonly data: readonly ProjectSummary[] }

export const useProjectsStore = defineStore('projects', () => {
  const state = ref<ProjectsState>({ status: 'loading' })

  /** Fetches or refreshes without going back to loading. False means it failed. */
  async function load(): Promise<boolean> {
    try {
      const { data, error } = await supabase
        .from('projects')
        .select('id, name, color, icon, kind, is_private_inbox')
        .is('archived_at', null)
        .order('is_private_inbox', { ascending: false })
        .order('name')
      if (error) throw error
      state.value = { status: 'ready', data }
      return true
    } catch {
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

  return { state, load, retry }
})
