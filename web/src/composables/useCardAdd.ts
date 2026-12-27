// The quick-add form's state: the title being typed, adding it, and retrying without duplicates.
import { onScopeDispose, ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue'
import { newUuid } from '@/lib/uuid'
import { useBoardStore } from '@/stores/board'
import { addFailedMessage, useFailuresStore } from '@/stores/failures'

export interface CardAdd {
  readonly newTitle: Ref<string>
  readonly addProblems: ShallowRef<readonly string[]>
  add: () => Promise<void>
}

interface Target {
  readonly projectId: () => string
  /** The column a card is being added to, or null. */
  readonly addingColumnId: () => string | null
}

export function useCardAdd(target: Target): CardAdd {
  const board = useBoardStore()
  const failures = useFailuresStore()
  const newTitle = ref('')
  const addProblems = shallowRef<readonly string[]>([])
  // Adds that may or may not have happened: the same title again goes out under the same id.
  const unsure = new Map<string, string>()
  // Which opening of the form a late answer belongs to.
  let session = 0

  // Leaving the board ends the form too.
  onScopeDispose(() => (session += 1))

  watch(target.addingColumnId, () => {
    session += 1
    newTitle.value = ''
    addProblems.value = []
  })

  async function add(): Promise<void> {
    const columnId = target.addingColumnId()
    const title = newTitle.value.trim()
    if (columnId === null || title === '') return
    const opened = session
    const projectId = target.projectId().toLowerCase()
    const key = JSON.stringify([columnId, title])
    const id = failures.takeAdd(columnId, title) ?? unsure.get(key) ?? newUuid()
    unsure.delete(key)
    newTitle.value = ''
    const result = await board.createCard(projectId, columnId, title, id)
    if (result.status !== 'failed') return
    const isIdUsable = result.code !== 'id_unavailable'
    const message = addFailedMessage(title, result.message)
    if (opened !== session) {
      const cardId = isIdUsable ? id : newUuid()
      failures.report({ kind: 'add', projectId, columnId, cardId, title, message })
      return
    }
    if (isIdUsable) unsure.set(key, id)
    addProblems.value = [...addProblems.value, message]
    if (newTitle.value === '') newTitle.value = title
  }

  return { newTitle, addProblems, add }
}
