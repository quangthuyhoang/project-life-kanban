<script setup lang="ts">
// A save that failed after its sheet was closed: says so, and hands the typed text back.
import type { Unsaved } from '@/stores/board'

defineProps<{ entry: Unsaved }>()
const emit = defineEmits<{ open: []; dismiss: [] }>()

const BUTTON = 'min-h-11 shrink-0 px-2 underline'
</script>

<template>
  <div role="alert" class="mt-2 shrink-0">
    <p class="wrap-anywhere">{{ entry.message }}</p>
    <details>
      <summary class="min-h-11 content-center underline">What you typed</summary>
      <p class="font-semibold wrap-anywhere">{{ entry.draft.title }}</p>
      <p class="max-h-32 overflow-y-auto whitespace-pre-wrap wrap-anywhere">
        {{ entry.draft.notes }}
      </p>
    </details>
    <button type="button" :class="BUTTON" @click="emit('open')">Open card</button>
    <button type="button" :class="BUTTON" @click="emit('dismiss')">Dismiss</button>
  </div>
</template>
