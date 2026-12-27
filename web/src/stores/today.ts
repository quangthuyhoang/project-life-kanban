// Today store: the caller's Today list from today_candidates(), in the order the database returns it.
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { supabase } from '@/lib/supabase'
import type { TodayCandidate } from '@/api/types'

export type TodayState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: string }
  | { readonly status: 'ready'; readonly data: readonly TodayCandidate[] }

export const useTodayStore = defineStore('today', () => {
  const state = ref<TodayState>({ status: 'loading' })

  // Requests are numbered so a slow, older response can't replace what a newer one delivered.
  let latestRequest = 0
  let shownRequest = 0

  /** Fetches or refreshes. Never goes back to loading, so a refresh is silent. */
  async function load(): Promise<void> {
    const request = ++latestRequest
    try {
      // No p_day: the database decides what "today" is in the profile's timezone.
      const { data, error } = await supabase.rpc('today_candidates')
      if (error) throw error
      if (request < shownRequest) return
      shownRequest = request
      state.value = { status: 'ready', data }
    } catch {
      // Keep a list already on screen; an outdated failure says nothing about newer requests.
      if (request !== latestRequest || state.value.status === 'ready') return
      state.value = { status: 'error', error: 'Could not load your Today list.' }
    }
  }

  /** Loads again after an error, showing the loading state since the user asked for it. */
  async function retry(): Promise<void> {
    if (state.value.status === 'error') state.value = { status: 'loading' }
    await load()
  }

  return { state, load, retry }
})
