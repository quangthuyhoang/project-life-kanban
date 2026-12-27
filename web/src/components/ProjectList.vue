<script setup lang="ts">
// Presentational list of projects; colour is decoration only, the name carries the meaning.
import { RouterLink } from 'vue-router'
import type { ProjectSummary } from '@/stores/projects'

defineProps<{ projects: readonly ProjectSummary[] }>()
</script>

<template>
  <ul class="flex flex-col gap-2">
    <li v-for="project in projects" :key="project.id" class="flex flex-wrap items-center gap-2">
      <RouterLink
        :to="{ name: 'board', params: { projectId: project.id } }"
        class="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-lg border border-neutral-300 px-4 hover:bg-neutral-100 focus-visible:outline-2 dark:border-neutral-700 dark:hover:bg-neutral-800"
      >
        <span
          aria-hidden="true"
          class="size-3 shrink-0 rounded-full"
          :style="{ backgroundColor: project.color }"
        ></span>
        <span v-if="project.icon" aria-hidden="true" class="shrink-0">{{ project.icon }}</span>
        <span class="min-w-0 font-medium wrap-anywhere">{{ project.name }}</span>
        <span
          v-if="project.is_private_inbox"
          class="ml-auto rounded-full border border-current px-2 text-xs"
        >
          Private
        </span>
      </RouterLink>
      <slot name="action" :project="project" />
    </li>
  </ul>
</template>
