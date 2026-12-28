<script setup lang="ts">
// A card's notes, rendered. Load it lazily: it carries the Markdown renderer and the sanitizer.
import { computed } from 'vue'
import { renderNotes } from '@/lib/markdown'

const props = defineProps<{ source: string }>()

const html = computed(() => renderNotes(props.source))
</script>

<template>
  <!-- v-html is safe here only because renderNotes sanitizes; nowhere else may use it. -->
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div class="card-notes wrap-anywhere" v-html="html"></div>
</template>

<style scoped>
/* Tailwind's reset strips the styles of rendered elements, which have no classes to put them on. */
.card-notes :deep(:is(p, ul, ol, pre, blockquote, table)) {
  margin-block: 0.5em;
}
.card-notes :deep(ul) {
  list-style: disc;
  padding-inline-start: 1.25em;
}
.card-notes :deep(ol) {
  list-style: decimal;
  padding-inline-start: 1.25em;
}
.card-notes :deep(:is(h1, h2, h3, h4)) {
  font-weight: 600;
}
.card-notes :deep(a) {
  text-decoration: underline;
}
.card-notes :deep(pre) {
  overflow-x: auto;
}
.card-notes :deep(blockquote) {
  border-inline-start: 3px solid currentcolor;
  padding-inline-start: 0.75em;
}
</style>
