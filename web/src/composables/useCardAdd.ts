// The quick-add form's state: the title being typed, adding it, and retrying without duplicates.
import { ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue'
import { newUuid } from '@/lib/uuid'
import { useBoardStore } from '@/stores/board'

export interface CardAdd {
  readonly newTitle: Ref<string>
  readonly addProblems: ShallowRef<readonly string[]>
  add: () => Promise<void>
}

interface Target {
  readonly projectId: () => string
  /** The column a card is being added to, or null. */
  readonly addingColumnId: () => string | null
  /** Told about an add that failed after its form was gone. */
  readonly onLateFailure: (message: string) => void
}

export function useCardAdd(target: Target): CardAdd {
  const board = useBoardStore()
  const newTitle = ref('')
  const addProblems = shallowRef<readonly string[]>([])
  // Adds that may or may not have happened: the same title again goes out under the same id.
  const unsure = new Map<string, string>()
  // Which opening of the form a late answer belongs to.
  let session = 0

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
    const key = JSON.stringify([columnId, title])
    const id = unsure.get(key) ?? newUuid()
    unsure.delete(key)
    newTitle.value = ''
    const result = await board.createCard(target.projectId().toLowerCase(), columnId, title, id)
    if (result.status !== 'failed') return
    if (result.code !== 'id_unavailable') unsure.set(key, id)
    const message = `Could not add “${title}”. ${result.message}`
    if (opened !== session) {
      target.onLateFailure(message)
      return
    }
    addProblems.value = [...addProblems.value, message]
    if (newTitle.value === '') newTitle.value = title
  }

  return { newTitle, addProblems, add }
}
