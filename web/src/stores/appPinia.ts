// The app's Pinia. It throws away every data store when the signed-in user changes, so one person's
// data never reaches the next person who signs in on the same tab.
import { watch } from 'vue'
import { createPinia, type Pinia, type PiniaPlugin, type Store } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { useServerStatusStore } from '@/stores/serverStatus'

// Opt-out, so a new store is cleared unless someone decides it holds nothing about a user.
const KEPT_ACROSS_USERS: ReadonlySet<string> = new Set(['auth', 'serverStatus'])

/**
 * A cleared store is disposed, not emptied: its next `useXStore()` call builds a new one, and a
 * request still running for the previous user can only write into the discarded one. So anything
 * that outlives a user change (App.vue) must look a data store up again instead of holding it.
 */
function clearDataOnUserChange(): PiniaPlugin {
  const personal = new Map<string, Store>()

  return ({ pinia, store }) => {
    if (!KEPT_ACROSS_USERS.has(store.$id)) personal.set(store.$id, store)
    if (store.$id !== 'auth') return

    const auth = useAuthStore(pinia)
    // Sync, so the old data is gone before anything can render for the new user id. A token
    // refresh or a repeated SIGNED_IN keeps the id, so it does not get here.
    watch(
      () => auth.user?.id,
      () => {
        for (const [id, dataStore] of personal) {
          dataStore.$dispose()
          delete pinia.state.value[id]
        }
        personal.clear()
        // A rejected session says nothing about the next one; reachability (`status`) still holds.
        useServerStatusStore(pinia).setSessionRejected(false)
      },
      { flush: 'sync' },
    )
  }
}

export function createAppPinia(): Pinia {
  const pinia = createPinia()
  pinia.use(clearDataOnUserChange())
  return pinia
}
