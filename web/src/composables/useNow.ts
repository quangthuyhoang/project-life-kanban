// The current time for labels that go stale: ticks each minute and when the page is shown again.
import { computed, onScopeDispose, shallowRef, type Ref } from 'vue'

export const NOW_INTERVAL_MS = 60_000

/** Call once per view and pass the value down, so a list shares one timer. */
export function useNow(): Readonly<Ref<Date>> {
  const now = shallowRef(new Date())
  let timer: number | null = null

  function tick(): void {
    now.value = new Date()
  }

  function stopTimer(): void {
    if (timer === null) return
    window.clearInterval(timer)
    timer = null
  }

  function startTimer(): void {
    stopTimer()
    timer = window.setInterval(tick, NOW_INTERVAL_MS)
  }

  function onVisibilityChange(): void {
    if (document.hidden) return stopTimer()
    tick()
    startTimer()
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  if (!document.hidden) startTimer()

  onScopeDispose(() => {
    stopTimer()
    document.removeEventListener('visibilitychange', onVisibilityChange)
  })

  return computed(() => now.value)
}
