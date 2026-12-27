// Calls `refresh` each time the page comes back to the foreground, until the scope is disposed.
import { onScopeDispose } from 'vue'

export function useRefreshOnVisible(refresh: () => void): void {
  function onVisibilityChange(): void {
    if (!document.hidden) refresh()
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  onScopeDispose(() => document.removeEventListener('visibilitychange', onVisibilityChange))
}
