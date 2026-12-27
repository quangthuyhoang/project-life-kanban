<script setup lang="ts">
// The question a sheet asks, in its footer, before typed text is thrown away.
import { onMounted, useId, useTemplateRef } from 'vue'

const emit = defineEmits<{ keep: []; discard: [] }>()

const id = useId()
const keepButton = useTemplateRef<HTMLButtonElement>('keepButton')
onMounted(() => keepButton.value?.focus())
</script>

<template>
  <div role="alertdialog" :aria-labelledby="id">
    <p :id="id" class="mb-2 font-semibold">Discard unsaved changes?</p>
    <div class="flex gap-2">
      <button
        ref="keepButton"
        type="button"
        class="min-h-11 flex-1 rounded-lg bg-accent px-4 font-semibold text-white dark:bg-accent-dark dark:text-neutral-900"
        @click="emit('keep')"
      >
        Keep editing
      </button>
      <button
        type="button"
        class="min-h-11 flex-1 rounded-lg border border-neutral-400 px-4"
        @click="emit('discard')"
      >
        Discard
      </button>
    </div>
  </div>
</template>
