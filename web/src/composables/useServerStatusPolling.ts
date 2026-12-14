// Polls /health every 30 s while the tab is visible and re-checks on focus and online/offline.
import { onScopeDispose } from 'vue'
import { useServerStatusStore } from '@/stores/serverStatus'

export const POLL_INTERVAL_MS = 30_000

export function useServerStatusPolling(): void {
  const serverStatus = useServerStatusStore()
  let timer: number | null = null

  function runCheck(): void {
    serverStatus.check().catch(() => undefined)
  }

  function stopTimer(): void {
    if (timer === null) return
    window.clearInterval(timer)
    timer = null
  }

  function startTimer(): void {
    stopTimer()
    timer = window.setInterval(runCheck, POLL_INTERVAL_MS)
  }

  function onVisibilityChange(): void {
    if (document.hidden) return stopTimer()
    runCheck()
    startTimer()
  }

  function onOffline(): void {
    serverStatus.report('offline')
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('focus', runCheck)
  window.addEventListener('online', runCheck)
  window.addEventListener('offline', onOffline)

  runCheck()
  if (!document.hidden) startTimer()

  onScopeDispose(() => {
    stopTimer()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('focus', runCheck)
    window.removeEventListener('online', runCheck)
    window.removeEventListener('offline', onOffline)
  })
}
