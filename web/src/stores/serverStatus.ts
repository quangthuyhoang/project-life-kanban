// Server status store: whether the API is reachable, fed by /health checks and API call outcomes.
import { ref } from 'vue'
import { defineStore } from 'pinia'
import { getHealth, type ServerStatus } from '@/api/client'

/** 'unknown' until the first check finishes, so the UI doesn't flash an offline banner. */
export type ServerState = ServerStatus | 'unknown'

export const useServerStatusStore = defineStore('serverStatus', () => {
  const status = ref<ServerState>('unknown')

  function report(next: ServerStatus): void {
    status.value = next
  }

  async function check(): Promise<void> {
    report(await getHealth())
  }

  return { status, report, check }
})
