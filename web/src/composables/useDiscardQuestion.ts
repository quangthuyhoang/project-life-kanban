// "Discard unsaved changes?" for a sheet that holds typed text: every way of closing it asks first.
import { ref, watch, type Ref } from 'vue'

export interface DiscardQuestion {
  readonly isAsking: Ref<boolean>
  /** Whether the sheet may close now; otherwise it asks, or takes the question back. */
  mayClose: () => boolean
}

export function useDiscardQuestion(isDirty: () => boolean): DiscardQuestion {
  const isAsking = ref(false)

  // A save that was on its way has arrived, or the edit was undone: nothing left to ask about.
  watch(isDirty, (dirty) => {
    if (!dirty) isAsking.value = false
  })

  function mayClose(): boolean {
    if (isAsking.value) {
      isAsking.value = false
      return false
    }
    if (!isDirty()) return true
    isAsking.value = true
    return false
  }

  return { isAsking, mayClose }
}
