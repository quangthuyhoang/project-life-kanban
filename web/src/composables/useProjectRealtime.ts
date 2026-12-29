// Live updates for one project's board and card sheet. A complete, newer card is applied as it is;
// anything else (columns, the project, membership, a doubtful event) reads the board again.
import { onScopeDispose } from 'vue'
import { useLiveChannel, type Binding } from '@/composables/useLiveChannel'
import { coalesce } from '@/lib/coalesce'
import { parseCard, textField, type RowChange } from '@/lib/realtimeEvents'
import { useBoardStore } from '@/stores/board'
import { useCommentsStore } from '@/stores/comments'
import type { Card } from '@/api/types'

/** How long card events are gathered, so that a renumbered column is redrawn once. */
export const APPLY_MS = 50

/** `projectId` is null for no channel; `reload` reads that project's board again. */
export function useProjectRealtime(
  projectId: () => string | null,
  reload: () => Promise<unknown>,
): void {
  const board = useBoardStore()
  const comments = useCommentsStore()
  const boardReload = coalesce(reload)
  const commentReload = coalesce(() => comments.refreshShown())
  let gathered: Card[] = []
  let applyTimer: ReturnType<typeof setTimeout> | undefined

  const key = (): string | null => projectId()?.toLowerCase() ?? null

  /** The board on screen, when it is this channel's. */
  function shown(id: string) {
    const loaded = board.state
    return loaded.status === 'ready' && loaded.project.id === id ? loaded : null
  }

  function apply(id: string): void {
    applyTimer = undefined
    const cards = gathered
    gathered = []
    const loaded = shown(id)
    const columnIds = new Set(loaded?.columns.map((column) => column.id))
    const versions = new Map(loaded?.cards.map((card) => [card.id, card.version]))
    for (const card of cards) {
      // Ours, or already read: applying it again would only redraw.
      if ((versions.get(card.id) ?? 0) >= card.version) continue
      versions.set(card.id, card.version)
      // A column we don't know of: the columns have changed too.
      if (loaded && !columnIds.has(card.column_id)) boardReload.request()
      board.takeCard(card)
    }
  }

  function onCard(id: string, change: RowChange | null): void {
    const card = change && parseCard(change.row)
    if (!card) return boardReload.request()
    if (card.project_id !== id) return
    gathered.push(card)
    applyTimer ??= setTimeout(() => apply(id), APPLY_MS)
  }

  /** A DELETE names only a row, and arrives for every project: act on rows we show. */
  function onGone(change: RowChange | null, ids: readonly string[]): void {
    const gone = change && textField(change.old, 'id')
    if (!change || (gone !== undefined && gone !== null && ids.includes(gone)))
      boardReload.request()
  }

  function bindings(id: string): readonly Binding[] {
    const filter = `project_id=eq.${id}`
    const again = (): void => boardReload.request()
    return [
      { table: 'cards', event: '*', filter, on: (change) => onCard(id, change) },
      {
        table: 'cards',
        event: 'DELETE',
        on: (change) => onGone(change, shown(id)?.cards.map((card) => card.id) ?? []),
      },
      // Columns and projects have no version to compare: read them.
      { table: 'board_columns', event: '*', filter, on: again },
      {
        table: 'board_columns',
        event: 'DELETE',
        on: (change) => onGone(change, shown(id)?.columns.map((column) => column.id) ?? []),
      },
      { table: 'projects', event: 'UPDATE', filter: `id=eq.${id}`, on: again },
      // Someone joining, or a role change.
      { table: 'project_members', event: '*', filter, on: again },
      // A removal. The event names nothing, so anyone's, from any project, reads again (see the migration).
      { table: 'project_members', event: 'DELETE', on: again },
      {
        table: 'comments',
        event: '*',
        filter,
        on: (change) => {
          const cardId = change ? textField(change.row, 'card_id') : undefined
          if (cardId === undefined || comments.isShown(cardId)) commentReload.request()
        },
      },
    ]
  }

  function drop(): void {
    clearTimeout(applyTimer)
    applyTimer = undefined
    gathered = []
    boardReload.cancel()
    commentReload.cancel()
  }

  useLiveChannel({
    key,
    bindings,
    onLive: () => {
      boardReload.request()
      commentReload.request()
    },
    onLeft: drop,
  })
  onScopeDispose(drop)
}
