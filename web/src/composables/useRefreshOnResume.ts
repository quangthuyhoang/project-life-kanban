// Calls `refresh` when the page returns to the foreground or the connection comes back, until the
// scope is disposed.
import { onScopeDispose } from 'vue'

export function useRefreshOnResume(refresh: () => void): void {
  // A hidden page is left alone: it refreshes when it is shown again.
  function refreshIfVisible(): void {
    if (!document.hidden) refresh()
  }

  document.addEventListener('visibilitychange', refreshIfVisible)
  window.addEventListener('online', refreshIfVisible)
  onScopeDispose(() => {
    document.removeEventListener('visibilitychange', refreshIfVisible)
    window.removeEventListener('online', refreshIfVisible)
  })
}
