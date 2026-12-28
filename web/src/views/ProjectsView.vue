<script setup lang="ts">
// Projects screen: greets the user and lists projects (Supabase) with all four data states.
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import NewProjectSheet from '@/components/NewProjectSheet.vue'
import PausedNotice from '@/components/PausedNotice.vue'
import ProjectList from '@/components/ProjectList.vue'
import StaleNotice from '@/components/StaleNotice.vue'
import { usePausedReason } from '@/composables/usePausedReason'
import { useProjectsRealtime } from '@/composables/useProjectsRealtime'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'
import { useTimezone } from '@/composables/useTimezone'
import { useAuthStore } from '@/stores/auth'
import { useFailuresStore } from '@/stores/failures'
import { useMeStore } from '@/stores/me'
import { useProjectAdminStore } from '@/stores/projectAdmin'
import { useProjectsStore } from '@/stores/projects'
import type { ProjectCreate } from '@/api/types'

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

const admin = useProjectAdminStore()
const { isSaving, isCreatingProject } = storeToRefs(admin)
const failures = useFailuresStore()
const router = useRouter()
const pausedNoticeId = useId()
const isAdding = ref(false)
const createError = ref('')
/** Failed restores, by project. */
const restoreErrors = ref<Readonly<Record<string, string>>>({})
const restoring = ref<ReadonlySet<string>>(new Set())

function openNewProject(): void {
  createError.value = ''
  isAdding.value = true
}

async function create(body: ProjectCreate): Promise<void> {
  // The store knows of a create made before the screen was left and come back to.
  if (isCreatingProject.value) return
  createError.value = ''
  const result = await admin.createProject(body)
  if (result.status === 'saved') failures.resolve({ kind: 'new-project', body })
  if (result.status === 'failed') {
    const message = `Creating “${body.name}”: ${result.message}`
    if (isAdding.value) createError.value = result.message
    else failures.report({ kind: 'new-project', body, message })
  }
  // Closing the sheet meanwhile means staying here; the list has the new project.
  if (result.status !== 'saved' || !isAdding.value) return
  isAdding.value = false
  await router.push({ name: 'board', params: { projectId: result.saved.id } })
}

async function restore(projectId: string, name: string): Promise<void> {
  if (restoring.value.has(projectId)) return
  restoring.value = new Set([...restoring.value, projectId])
  restoreErrors.value = { ...restoreErrors.value, [projectId]: '' }
  const result = await admin.updateProject(projectId, { archived: false })
  restoring.value = new Set([...restoring.value].filter((id) => id !== projectId))
  if (result.status !== 'failed') return
  if (isShown) restoreErrors.value = { ...restoreErrors.value, [projectId]: result.message }
  else {
    const message = `Restoring “${name}”: ${result.message}`
    failures.report({ kind: 'project', projectId, message })
  }
}

// Left the screen: a create still on its way must not pull the user to its board, and a failure
// has to be kept for wherever they are now.
let isShown = true
onBeforeUnmount(() => {
  isAdding.value = false
  isShown = false
})

// The channel first: see useLiveChannel.
useProjectsRealtime(() => reload())
const { reload, gaveUpAt } = useRefreshOnResume(() => projects.load(), { keepTrying: true })
const timezone = useTimezone()

onMounted(() => {
  reload().catch(() => undefined)
  me.load().catch(() => undefined)
})
</script>

<template>
  <h1 class="text-2xl font-semibold">Projects</h1>
  <p class="mt-1 text-neutral-700 dark:text-neutral-300">{{ greeting }}</p>
  <PausedNotice :id="pausedNoticeId" :reason="pausedReason" />
  <StaleNotice
    v-if="projectsState.status === 'ready'"
    :gave-up-at="gaveUpAt"
    :loaded-at="projects.loadedAt"
    :is-paused="pausedReason !== null"
    :time-zone="timezone"
  />
  <button
    type="button"
    aria-haspopup="dialog"
    class="mt-3 min-h-11 rounded-lg bg-accent px-4 font-semibold text-white disabled:opacity-50 dark:bg-accent-dark dark:text-neutral-900"
    :disabled="pausedReason !== null"
    :aria-describedby="pausedReason ? pausedNoticeId : undefined"
    @click="openNewProject"
  >
    New project
  </button>
  <p v-if="isSaving" role="status" class="mt-2 text-sm">Saving changes…</p>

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

    <details v-if="projectsState.status === 'ready' && projectsState.archived.length" class="mt-4">
      <summary class="min-h-11 content-center font-semibold">
        Archived ({{ projectsState.archived.length }})
      </summary>
      <ProjectList :projects="projectsState.archived" class="mt-2">
        <template #action="{ project }">
          <template v-if="project.isOwner">
            <button
              type="button"
              class="min-h-11 rounded-lg border border-neutral-400 px-4 disabled:opacity-50"
              :aria-label="`Restore ${project.name}`"
              :disabled="pausedReason !== null || restoring.has(project.id)"
              :aria-describedby="pausedReason ? pausedNoticeId : undefined"
              @click="restore(project.id, project.name)"
            >
              Restore
            </button>
            <p
              v-if="restoreErrors[project.id]"
              role="alert"
              class="w-full text-sm text-danger-text dark:text-danger-text-dark"
            >
              {{ restoreErrors[project.id] }}
            </p>
          </template>
        </template>
      </ProjectList>
    </details>
  </div>

  <NewProjectSheet
    v-model:open="isAdding"
    :paused-reason="pausedReason"
    :is-creating="isCreatingProject"
    :error="createError"
    @create="create"
  />
</template>
