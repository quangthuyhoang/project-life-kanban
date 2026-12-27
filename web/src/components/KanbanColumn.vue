<script setup lang="ts">
// One board column: labelled region with its name, card count, cards and "Add card".
import { useId, useTemplateRef } from 'vue'
import CardItem from '@/components/CardItem.vue'
import { useIsOverflowing } from '@/composables/useIsOverflowing'
import type { BoardCard, BoardColumn } from '@/stores/board'

defineProps<{
  column: BoardColumn
  cards: readonly BoardCard[]
  timezone: string
  now: Date
  /** Whether the user's role adds cards at all. */
  canAdd?: boolean
  /** Why adding is off for now, as the id of the element that says so. */
  pausedNoticeId?: string | null
  /** Cards whose save is slow. */
  savingIds?: ReadonlySet<string>
}>()
const emit = defineEmits<{ open: [cardId: string]; add: [columnId: string] }>()

const headingId = useId()
const list = useTemplateRef<HTMLElement>('list')
// A list that scrolls needs a tab stop for keyboard users; one that fits does not.
const isScrollable = useIsOverflowing(list)
</script>

<template>
  <section
    :aria-labelledby="headingId"
    class="flex w-full min-w-0 shrink-0 snap-start snap-always flex-col gap-2 rounded-xl bg-neutral-100 p-2 md:w-72 tall:min-h-0 dark:bg-neutral-800"
  >
    <h2 :id="headingId" class="flex items-baseline justify-between gap-2 px-1 font-semibold">
      <span class="min-w-0 wrap-anywhere">{{ column.name }}</span>
      <span class="text-sm font-normal text-neutral-700 dark:text-neutral-300">
        {{ cards.length }}<span class="sr-only">{{ cards.length === 1 ? ' card' : ' cards' }}</span>
      </span>
    </h2>
    <p v-if="cards.length === 0" class="px-1 text-sm text-neutral-700 dark:text-neutral-300">
      No cards
    </p>
    <!-- Never scrolls on short viewports, where the page does instead. -->
    <ul
      v-else
      ref="list"
      :tabindex="isScrollable ? 0 : undefined"
      :aria-labelledby="headingId"
      class="relative flex flex-col gap-2 rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 tall:min-h-0 tall:flex-1 tall:overflow-y-auto"
    >
      <li v-for="card in cards" :key="card.id">
        <CardItem
          :card="card"
          :is-done="card.completed_at !== null || column.category === 'done'"
          :timezone="timezone"
          :now="now"
          :is-saving="savingIds?.has(card.id)"
          @open="emit('open', $event)"
        />
      </li>
    </ul>
    <button
      v-if="canAdd"
      type="button"
      aria-haspopup="dialog"
      class="min-h-11 shrink-0 rounded-lg px-1 text-left text-accent focus-visible:outline-2 focus-visible:-outline-offset-2 disabled:opacity-50 dark:text-accent-dark"
      :disabled="pausedNoticeId != null"
      :aria-describedby="pausedNoticeId ?? undefined"
      @click="emit('add', column.id)"
    >
      <span aria-hidden="true">+</span> Add card<span class="sr-only"> to {{ column.name }}</span>
    </button>
  </section>
</template>
