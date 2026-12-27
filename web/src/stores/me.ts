// Me store: the signed-in user's profile from GET /api/me, with a distinct "profile missing" state.
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { ApiError, getMe } from '@/api/client'
import type { Me } from '@/api/types'

export type MeState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | {
      readonly status: 'error'
      readonly error: string
      readonly isProfileMissing: boolean
      readonly isSessionRejected: boolean
    }
  | { readonly status: 'ready'; readonly data: Me }

export const useMeStore = defineStore('me', () => {
  const state = ref<MeState>({ status: 'idle' })

  // Separate from `state`, which stays ready while a held profile is refreshed.
  let isFetching = false

  async function load(): Promise<void> {
    if (isFetching) return
    isFetching = true
    if (state.value.status !== 'ready') state.value = { status: 'loading' }
    try {
      state.value = { status: 'ready', data: await getMe() }
    } catch (error) {
      // Keep a profile we already have; a failed refresh should not blank the screen.
      if (state.value.status === 'ready') return
      const isProfileMissing = error instanceof ApiError && error.status === 404
      const isSessionRejected = error instanceof ApiError && error.isSessionRejected
      state.value = {
        status: 'error',
        isProfileMissing,
        isSessionRejected,
        error: isProfileMissing
          ? 'Your profile is missing.'
          : 'Could not load your profile right now.',
      }
    } finally {
      isFetching = false
    }
  }

  return { state, load }
})
