<script setup lang="ts">
// Quick add: a title is enough. Enter submits and the field stays for the next card.
import { useId } from 'vue'
import { TITLE_MAX_LENGTH } from '@/lib/cardForm'

defineProps<{
  /** Why adding is off for now, or null. */
  paused: string | null
  problems: readonly string[]
}>()
const title = defineModel<string>({ required: true })
const emit = defineEmits<{ add: [] }>()

const id = useId()
</script>

<template>
  <form class="flex flex-col gap-3" @submit.prevent="emit('add')">
    <label :for="id" class="text-sm font-semibold">Title</label>
    <input
      :id="id"
      v-model="title"
      type="text"
      autofocus
      enterkeyhint="done"
      autocomplete="off"
      :maxlength="TITLE_MAX_LENGTH"
      :readonly="paused !== null"
      class="min-h-11 rounded-lg border border-neutral-400 bg-white px-3 text-base dark:bg-neutral-900"
    />
    <p v-if="paused" class="text-sm text-neutral-700 dark:text-neutral-300">{{ paused }}</p>
    <div
      v-if="problems.length"
      role="alert"
      class="rounded-lg bg-danger-surface p-3 text-sm text-danger-text dark:bg-danger-surface-dark dark:text-danger-text-dark"
    >
      <p v-for="(message, index) in problems" :key="`${index}-${message}`">{{ message }}</p>
    </div>
    <button
      type="submit"
      class="min-h-11 rounded-lg bg-accent px-4 font-semibold text-white disabled:opacity-50 dark:bg-accent-dark dark:text-neutral-900"
      :disabled="paused !== null || !title.trim()"
    >
      Add card
    </button>
  </form>
</template>
