// Live updates for the Projects list: a project changing, or the user joining or leaving one.
import { onScopeDispose } from 'vue'
import { useLiveChannel } from '@/composables/useLiveChannel'
import { coalesce } from '@/lib/coalesce'
import { textField } from '@/lib/realtimeEvents'
import { useAuthStore } from '@/stores/auth'
import { useProjectsStore } from '@/stores/projects'

export function useProjectsRealtime(reload: () => Promise<unknown>): void {
  const auth = useAuthStore()
  const projects = useProjectsStore()
  const grouped = coalesce(reload)
  const again = (): void => grouped.request()

  function listedIds(): readonly string[] {
    const list = projects.state
    return list.status === 'ready' ? [...list.data, ...list.archived].map(({ id }) => id) : []
  }

  useLiveChannel({
    key: () => auth.user?.id ?? null,
    bindings: (userId) => [
      {
        table: 'projects',
        event: '*',
        on: (change) => {
          // A DELETE arrives for every project, naming only its id.
          if (change?.type === 'DELETE') {
            const gone = textField(change.old, 'id')
            if (!listedIds().some((id) => id === gone)) return
          }
          again()
        },
      },
      { table: 'project_members', event: '*', filter: `user_id=eq.${userId}`, on: again },
      // A removal. The event says nothing about whose it is (see the migration).
      { table: 'project_members', event: 'DELETE', on: again },
    ],
    onLive: again,
    onLeft: grouped.cancel,
  })
  onScopeDispose(grouped.cancel)
}
