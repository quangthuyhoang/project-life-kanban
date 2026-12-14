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

  async function load(): Promise<void> {
    const previous = state.value
    if (previous.status === 'error') state.value = { status: 'loading' }
    try {
      const { data, error } = await supabase
        .from('projects')
        .select('id, name, color, icon, kind, is_private_inbox')
        .is('archived_at', null)
        .order('is_private_inbox', { ascending: false })
        .order('name')
      if (error) throw error
      state.value = { status: 'ready', data }
    } catch {
      // Keep what we already show (offline read-only); only a first load becomes an error.
      if (previous.status === 'ready') return
      state.value = { status: 'error', error: 'Could not load your projects.' }
    }
  }

  return { state, load }
})
