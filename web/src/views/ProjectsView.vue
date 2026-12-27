<script setup lang="ts">
// Projects screen: greets the user and lists projects (Supabase) with all four data states.
import { computed, onMounted } from 'vue'
import { storeToRefs } from 'pinia'
import PausedNotice from '@/components/PausedNotice.vue'
import ProjectList from '@/components/ProjectList.vue'
import { usePausedReason } from '@/composables/usePausedReason'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'
import { useAuthStore } from '@/stores/auth'
import { useMeStore } from '@/stores/me'
import { useProjectsStore } from '@/stores/projects'

const auth = useAuthStore()
const me = useMeStore()
const projects = useProjectsStore()
const { state: meState } = storeToRefs(me)
const { state: projectsState } = storeToRefs(projects)
const { user } = storeToRefs(auth)
const pausedReason = usePausedReason()

// The greeting is a nicety: fall back to the email so it never blocks the project list.
const greeting = computed(() => {
  const name =
    meState.value.status === 'ready' ? meState.value.data.display_name : user.value?.email
  return name ? `Hi, ${name}` : 'Hi'
})

onMounted(() => {
  projects.load().catch(() => undefined)
  me.load().catch(() => undefined)
})

useRefreshOnResume(() => projects.load())
</script>

<template>
  <h1 class="text-2xl font-semibold">Projects</h1>
  <p class="mt-1 text-neutral-700 dark:text-neutral-300">{{ greeting }}</p>
  <PausedNotice :reason="pausedReason" />

  <div class="mt-4">
    <p v-if="projectsState.status === 'loading'" role="status">Loading projects…</p>
    <div
      v-else-if="projectsState.status === 'error'"
      role="alert"
      class="flex flex-col items-start gap-3"
    >
      <p>Error: {{ projectsState.error }}</p>
      <button
        type="button"
        class="min-h-11 rounded-lg border border-current px-4"
        @click="projects.retry()"
      >
        Retry
      </button>
    </div>
    <p v-else-if="projectsState.data.length === 0">No projects yet.</p>
    <ProjectList v-else :projects="projectsState.data" />
  </div>
</template>
