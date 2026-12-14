// Server status store: whether the API is reachable (/health) and whether it accepts our session.
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { getHealth, type ServerStatus } from '@/api/client'

/** 'unknown' until the first check finishes, so the UI doesn't flash an offline banner. */
export type ServerState = ServerStatus | 'unknown'

export const useServerStatusStore = defineStore('serverStatus', () => {
  const status = ref<ServerState>('unknown')
  const lastCheckedAt = ref<Date | null>(null)
  // Sticky: /health can't tell whether the API accepts our session, so only an authenticated
  // call succeeding clears it. Phase 1 writes must treat it as read-only.
  const isSessionRejected = ref(false)
  /** What the UI shows: offline wins, then degraded while the session is rejected, else /health. */
  const effectiveStatus = computed<ServerState>(() => {
    if (status.value === 'offline') return 'offline'
    return isSessionRejected.value ? 'degraded' : status.value
  })
  // Overlapping checks (poll, focus, Retry) can finish out of order; only the newest may win.
  let latestCheck = 0

  function report(next: ServerStatus): void {
    status.value = next
    lastCheckedAt.value = new Date()
  }

  function setSessionRejected(isRejected: boolean): void {
    isSessionRejected.value = isRejected
  }

  async function check(): Promise<void> {
    const id = ++latestCheck
    const result = await getHealth()
    if (id === latestCheck) report(result)
  }

  return {
    status,
    effectiveStatus,
    isSessionRejected,
    lastCheckedAt,
    report,
    setSessionRejected,
    check,
  }
})
