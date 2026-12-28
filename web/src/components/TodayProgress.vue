<script setup lang="ts">
// Today's progress strip: how much of the list is done, and each project's week.
import ProgressRing from '@/components/ProgressRing.vue'
import type { ProjectProgress } from '@/api/types'

defineProps<{
  done: number
  total: number
  /** Null until it has loaded, and left out if it can't be. */
  projects: readonly ProjectProgress[] | null
}>()
</script>

<template>
  <section aria-label="Progress" class="mt-3">
    <p v-if="total > 0" data-today-count class="font-semibold">{{ done }} of {{ total }} done</p>
    <template v-if="projects && projects.length > 0">
      <h2 class="mt-1 text-sm text-neutral-700 dark:text-neutral-300">This week</h2>
      <ul role="list" class="mt-1 flex flex-wrap gap-x-4 gap-y-2">
        <li v-for="project in projects" :key="project.project_id" class="flex items-center gap-2">
          <ProgressRing :done="project.done" :open="project.open" :color="project.color" />
          <span class="text-sm">
            <span class="block max-w-40 truncate font-semibold">{{ project.name }}</span>
            {{ project.done }} done, {{ project.open }} open
          </span>
        </li>
      </ul>
    </template>
  </section>
</template>
