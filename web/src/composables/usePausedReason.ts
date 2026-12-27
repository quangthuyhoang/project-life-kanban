// Why changes are currently paused, or null when they aren't; show it with PausedNotice.
import { computed, type ComputedRef } from 'vue'
import { storeToRefs } from 'pinia'
import { serverNotice } from '@/lib/serverNotice'
import { useServerStatusStore } from '@/stores/serverStatus'

export function usePausedReason(): ComputedRef<string | null> {
  const { status, isSessionRejected } = storeToRefs(useServerStatusStore())
  return computed(() => serverNotice(status.value, isSessionRejected.value)?.reason ?? null)
}
