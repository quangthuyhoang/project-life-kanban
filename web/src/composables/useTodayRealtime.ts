// Live updates for Today: any change that can alter the list or the week's numbers reads them again.
// Which cards belong on Today is the database's rule, so no event is applied directly.
import { onScopeDispose } from 'vue'
import { useLiveChannel, type Binding } from '@/composables/useLiveChannel'
import { coalesce } from '@/lib/coalesce'
import { textField, type RowChange } from '@/lib/realtimeEvents'
import { useAuthStore } from '@/stores/auth'
import { useTodayStore } from '@/stores/today'

export function useTodayRealtime(reload: () => Promise<unknown>): void {
  const auth = useAuthStore()
  const today = useTodayStore()
  const grouped = coalesce(reload)
  const again = (): void => grouped.request()

  function onCard(change: RowChange | null): void {
    // A DELETE names only a row, and arrives for everyone's cards.
    if (change?.type === 'DELETE') {
      const gone = textField(change.old, 'id')
      if (!today.items.some((row) => row.card_id === gone)) return
    }
    again()
  }

  function bindings(userId: string): readonly Binding[] {
    const mine = `user_id=eq.${userId}`
    return [
      // Row-level security leaves the cards of the user's projects.
      { table: 'cards', event: '*', on: onCard },
      // A column's category decides what is in progress or done.
      { table: 'board_columns', event: '*', on: again },
      { table: 'projects', event: 'UPDATE', on: again },
      { table: 'project_members', event: '*', filter: mine, on: again },
      // A removal. The event says nothing about whose it is (see the migration).
      { table: 'project_members', event: 'DELETE', on: again },
      { table: 'today_items', event: '*', filter: mine, on: again },
      // An unpin elsewhere. The event says nothing about whose it is (see the migration).
      { table: 'today_items', event: 'DELETE', on: again },
    ]
  }

  useLiveChannel({
    key: () => auth.user?.id ?? null,
    bindings: (userId) => bindings(userId),
    onLive: again,
    onLeft: grouped.cancel,
  })
  onScopeDispose(grouped.cancel)
}
