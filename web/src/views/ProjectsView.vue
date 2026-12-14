<script setup lang="ts">
// Projects screen: greets the user and lists projects (Supabase) with all four data states.
import { computed, onMounted } from 'vue'
import { storeToRefs } from 'pinia'
import ProjectList from '@/components/ProjectList.vue'
import { serverNotice } from '@/lib/serverNotice'
import { useAuthStore } from '@/stores/auth'
import { useMeStore } from '@/stores/me'
import { useProjectsStore } from '@/stores/projects'
import { useServerStatusStore } from '@/stores/serverStatus'

const auth = useAuthStore()
const me = useMeStore()
const projects = useProjectsStore()
const { state: meState } = storeToRefs(me)
const { state: projectsState } = storeToRefs(projects)
const { user } = storeToRefs(auth)
const { status: serverStatus, isSessionRejected } = storeToRefs(useServerStatusStore())

// The greeting is a nicety: fall back to the email so it never blocks the project list.
const greeting = computed(() => {
  const name =
    meState.value.status === 'ready' ? meState.value.data.display_name : user.value?.email
  return name ? `Hi, ${name}` : 'Hi'
})
const pausedReason = computed(
  () => serverNotice(serverStatus.value, isSessionRejected.value)?.reason,
)

onMounted(() => {
  projects.load().catch(() => undefined)
  me.load().catch(() => undefined)
})
</script>

<template>
  <h1 class="text-2xl font-semibold">Projects</h1>
  <p class="mt-1 text-neutral-700 dark:text-neutral-300">{{ greeting }}</p>
  <p v-if="pausedReason" class="mt-1 text-sm text-neutral-700 dark:text-neutral-300">
    Changes paused: {{ pausedReason }}.
  </p>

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
        @click="projects.load()"
      >
        Retry
      </button>
    </div>
    <p v-else-if="projectsState.data.length === 0">No projects yet.</p>
    <ProjectList v-else :projects="projectsState.data" />
  </div>
</template>
