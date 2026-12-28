<script setup lang="ts">
// Why a write failed and what others changed, announced next to the action. It scrolls on its own,
// so a long explanation never pushes a button out of the sheet.
import CardNotes from '@/components/CardNotesLazy'
import type { SheetProblem } from '@/composables/useCardSheet'

defineProps<{
  problem: SheetProblem
  /** Whether there is typed text that has not been saved. */
  hasTypedText: boolean
  canSave: boolean
}>()
</script>

<template>
  <div
    role="alert"
    class="max-h-[30dvh] shrink-0 overflow-y-auto rounded-lg bg-danger-surface p-3 text-sm text-danger-text dark:bg-danger-surface-dark dark:text-danger-text-dark"
  >
    <p>{{ problem.message }}</p>
    <ul>
      <li v-for="line in problem.changes" :key="line">{{ line }}</li>
    </ul>
    <p v-if="hasTypedText">
      Your text is kept.{{ canSave ? ` ${problem.saveHint ?? 'Save again to use it.'}` : '' }}
    </p>
    <!-- Open from the start: notes must have been shown before a save can replace them. -->
    <details v-if="problem.theirNotes !== null" open>
      <summary class="min-h-11 content-center underline">Their notes</summary>
      <CardNotes :source="problem.theirNotes" />
    </details>
  </div>
</template>
