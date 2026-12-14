<script setup lang="ts">
// Presentational list of projects; colour is decoration only, the name carries the meaning.
import type { ProjectSummary } from '@/stores/projects'

defineProps<{ projects: readonly ProjectSummary[] }>()
</script>

<template>
  <ul class="flex flex-col gap-2">
    <li
      v-for="project in projects"
      :key="project.id"
      class="flex min-h-14 items-center gap-3 rounded-lg border border-neutral-300 px-4 dark:border-neutral-700"
    >
      <span
        aria-hidden="true"
        class="size-3 shrink-0 rounded-full"
        :style="{ backgroundColor: project.color }"
      ></span>
      <span class="font-medium">{{ project.name }}</span>
      <span
        v-if="project.is_private_inbox"
        class="ml-auto rounded-full border border-current px-2 text-xs"
      >
        Private
      </span>
    </li>
  </ul>
</template>
