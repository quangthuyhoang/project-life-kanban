<script setup lang="ts">
// Project settings: name, color, icon, and archive (confirmed inside the sheet).
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import BottomSheet from '@/components/BottomSheet.vue'
import DiscardQuestion from '@/components/DiscardQuestion.vue'
import ProjectFields from '@/components/ProjectFields.vue'
import { useDiscardQuestion } from '@/composables/useDiscardQuestion'
import { projectChanges, rebaseProjectDraft, toProjectDraft } from '@/lib/projectForm'
import type { ProjectUpdate } from '@/api/types'
import type { BoardProject } from '@/stores/board'

const props = defineProps<{
  project: BoardProject
  pausedReason: string | null
  isSaving: boolean
  saveError: string
  isArchiving: boolean
  archiveError: string
}>()
const isOpen = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ save: [changes: ProjectUpdate]; archive: [] }>()

const id = useId()
// The values the form started from: only what differs from them is sent.
const base = ref(toProjectDraft(props.project))
const draft = ref(base.value)
const isConfirming = ref(false)
const archiveButton = useTemplateRef<HTMLButtonElement>('archiveButton')
const keepButton = useTemplateRef<HTMLButtonElement>('keepButton')

const changes = computed(() => projectChanges(draft.value, base.value))
const isPaused = computed(() => props.pausedReason !== null)
const cannotSave = computed(
  () => isPaused.value || props.isSaving || Object.keys(changes.value).length === 0,
)

// The project changed underneath. Not while a save is on its way: the shown values are then our
// own optimistic ones, and rolling them back must not take the typed text with them.
watch([() => toProjectDraft(props.project), () => props.isSaving], ([next, isSaving]) => {
  if (isSaving) return
  draft.value = rebaseProjectDraft(draft.value, base.value, next)
  base.value = next
})

// Typed and not sent: a save on its way already shows in the project.
const isDirty = computed(() => {
  const saved = props.isSaving ? toProjectDraft(props.project) : base.value
  return Object.keys(projectChanges(draft.value, saved)).length > 0
})
const { isAsking: isAskingDiscard, mayClose } = useDiscardQuestion(() => isDirty.value)

function save(): void {
  if (!cannotSave.value) emit('save', changes.value)
}

function confirmArchive(): void {
  isAskingDiscard.value = false
  isConfirming.value = true
  nextTick(() => keepButton.value?.focus()).catch(() => undefined)
}

function backFromConfirm(): void {
  isConfirming.value = false
  nextTick(() => archiveButton.value?.focus()).catch(() => undefined)
}

/** Whether the sheet may close now; otherwise it goes back a step or asks first. */
function requestClose(): boolean {
  if (!isConfirming.value) return mayClose()
  backFromConfirm()
  return false
}

defineExpose({ requestClose })

const BUTTON = 'min-h-11 rounded-lg border border-neutral-400 px-4 disabled:opacity-50'
const PRIMARY =
  'min-h-11 rounded-lg bg-accent px-4 font-semibold text-white disabled:opacity-50 dark:bg-accent-dark dark:text-neutral-900'
const ERROR = 'text-sm text-danger-text dark:text-danger-text-dark'
</script>

<template>
  <BottomSheet v-model:open="isOpen" title="Project settings" :before-close="requestClose">
    <div v-if="isConfirming" role="alertdialog" :aria-labelledby="`${id}-ask`" class="pb-1">
      <p :id="`${id}-ask`" class="font-semibold wrap-anywhere">Archive “{{ project.name }}”?</p>
      <p class="mt-1 text-sm">
        It becomes read-only and its cards leave Today. You can restore it from Projects.
      </p>
      <p v-if="pausedReason" :id="`${id}-paused-archive`" class="mt-2 text-sm">
        Changes paused: {{ pausedReason }}.
      </p>
      <p v-if="archiveError" role="alert" :class="[ERROR, 'mt-2']">{{ archiveError }}</p>
      <div class="mt-3 flex gap-2">
        <button
          ref="keepButton"
          type="button"
          :class="[PRIMARY, 'flex-1']"
          @click="backFromConfirm"
        >
          Keep project
        </button>
        <button
          type="button"
          :class="[BUTTON, 'flex-1']"
          :disabled="isPaused || isArchiving"
          :aria-describedby="pausedReason ? `${id}-paused-archive` : undefined"
          @click="emit('archive')"
        >
          {{ isArchiving ? 'Archiving…' : 'Archive' }}
        </button>
      </div>
    </div>

    <div v-else class="flex flex-col gap-4">
      <p v-if="pausedReason" :id="`${id}-paused`" class="text-sm">
        Changes paused: {{ pausedReason }}.
      </p>
      <form class="flex flex-col gap-4" @submit.prevent="save">
        <ProjectFields v-model="draft" :is-read-only="isPaused" />
        <p v-if="saveError" role="alert" :class="ERROR">{{ saveError }}</p>
        <button
          type="submit"
          :class="PRIMARY"
          :disabled="cannotSave"
          :aria-describedby="pausedReason ? `${id}-paused` : undefined"
        >
          {{ isSaving ? 'Saving…' : 'Save' }}
        </button>
      </form>
      <div
        v-if="!project.is_private_inbox"
        class="border-t border-neutral-300 pt-4 dark:border-neutral-700"
      >
        <button
          ref="archiveButton"
          type="button"
          :class="[BUTTON, 'w-full']"
          :disabled="isPaused"
          :aria-describedby="pausedReason ? `${id}-paused` : undefined"
          @click="confirmArchive"
        >
          Archive project…
        </button>
      </div>
    </div>

    <template v-if="isAskingDiscard" #footer>
      <DiscardQuestion @keep="isAskingDiscard = false" @discard="isOpen = false" />
    </template>
  </BottomSheet>
</template>
