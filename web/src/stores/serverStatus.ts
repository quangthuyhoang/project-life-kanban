// Server status store: whether the API is reachable, fed by /health checks and API call outcomes.
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { getHealth, type ServerStatus } from '@/api/client'

/** 'unknown' until the first check finishes, so the UI doesn't flash an offline banner. */
export type ServerState = ServerStatus | 'unknown'

export const useServerStatusStore = defineStore('serverStatus', () => {
  const status = ref<ServerState>('unknown')
  const lastCheckedAt = ref<Date | null>(null)
  // Overlapping checks (poll, focus, Retry) can finish out of order; only the newest may win.
  let latestCheck = 0

  function report(next: ServerStatus): void {
    status.value = next
    lastCheckedAt.value = new Date()
  }

  async function check(): Promise<void> {
    const id = ++latestCheck
    const result = await getHealth()
    if (id === latestCheck) report(result)
  }

  return { status, lastCheckedAt, report, check }
})
