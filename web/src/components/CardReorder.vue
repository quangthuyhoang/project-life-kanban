<script setup lang="ts">
// "Move up" and "Move down" in the card sheet: reordering within a column without dragging.
import { computed, nextTick, onScopeDispose, ref, useTemplateRef, watch } from 'vue'
import { useCardPlacement } from '@/composables/useCardPlacement'
import { positionFor, slotAt } from '@/lib/boardDrop'
import { canMoveCard } from '@/lib/permissions'
import { useBoardStore } from '@/stores/board'
import { useFailuresStore } from '@/stores/failures'
import type { MemberRole } from '@/api/types'

const props = defineProps<{
  cardId: string
  projectId: string
  role: MemberRole | null
  /** Why changes are off, or null; the sheet says it. */
  pausedReason: string | null
}>()

const board = useBoardStore()
const failures = useFailuresStore()
const { place } = useCardPlacement()

const card = computed(() => board.findCard(props.cardId))
const column = computed(() => {
  const state = board.state
  if (state.status !== 'ready') return undefined
  return state.columns.find((other) => other.id === card.value?.column_id)
})
const cards = computed(() => board.cardsByColumn.get(card.value?.column_id ?? '') ?? [])
const index = computed(() => cards.value.findIndex((other) => other.id === props.cardId))
const canReorder = computed(() => {
  const category = column.value?.category
  return category !== undefined && canMoveCard(props.role, category, category)
})

const announcement = ref('')
const error = ref('')
const up = useTemplateRef<HTMLButtonElement>('up')
const down = useTemplateRef<HTMLButtonElement>('down')

let isGone = false
onScopeDispose(() => (isGone = true))
watch(
  () => props.cardId,
  () => {
    announcement.value = ''
    error.value = ''
  },
)

async function move(step: -1 | 1): Promise<void> {
  const current = card.value
  const home = column.value
  const to = index.value + step
  if (!current || !home || to < 0 || to >= cards.value.length) return
  const { id, title, column_id: columnId } = current
  const { projectId } = props
  const others = cards.value.filter((other) => other.id !== id)
  const position = positionFor(
    others,
    slotAt(
      others.map((other) => other.id),
      to,
    ),
  )
  error.value = ''
  const sent = place({ id, title }, { columnId, position })
  announcement.value = `“${title}” moved to position ${to + 1} of ${cards.value.length} in ${home.name}.`
  await nextTick()
  // At either end the button used is off, which would drop the focus.
  const [used, other] = step === -1 ? [up.value, down.value] : [down.value, up.value]
  ;(used?.disabled ? other : used)?.focus()
  const failed = await sent
  if (failed === null) return
  if (isGone || props.cardId !== id) {
    failures.report({ kind: 'card', projectId, cardId: id, message: failed })
    return
  }
  announcement.value = ''
  error.value = failed
}

const BUTTON = 'min-h-11 flex-1 rounded-lg border border-neutral-400 px-4 disabled:opacity-50'
</script>

<template>
  <div v-if="cards.length > 1 && canReorder && !card?.isPending" class="flex flex-col gap-2">
    <div class="flex gap-2">
      <button
        ref="up"
        type="button"
        :class="BUTTON"
        :disabled="pausedReason !== null || index <= 0"
        @click="move(-1)"
      >
        <span aria-hidden="true">↑ </span>Move up
      </button>
      <button
        ref="down"
        type="button"
        :class="BUTTON"
        :disabled="pausedReason !== null || index >= cards.length - 1"
        @click="move(1)"
      >
        <span aria-hidden="true">↓ </span>Move down
      </button>
    </div>
    <p aria-live="polite" aria-atomic="true" class="sr-only">{{ announcement }}</p>
    <p v-if="error" role="alert" class="text-sm">{{ error }}</p>
  </div>
</template>
