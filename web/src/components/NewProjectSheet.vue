<script setup lang="ts">
// "New project": name, template, color and icon. Keeps what was typed until the sheet is reopened.
import { computed, ref, useId, watch } from 'vue'
import BottomSheet from '@/components/BottomSheet.vue'
import ProjectFields from '@/components/ProjectFields.vue'
import { DEFAULT_COLOR } from '@/lib/palette'
import { PROJECT_TEMPLATES, TEMPLATE_IDS } from '@/lib/projectTemplates'
import type { ProjectDraft } from '@/lib/projectForm'
import type { ProjectCreate, ProjectTemplate } from '@/api/types'

const props = defineProps<{
  pausedReason: string | null
  isCreating: boolean
  error: string
}>()
const isOpen = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ create: [project: ProjectCreate] }>()

const id = useId()
const empty: ProjectDraft = { name: '', color: DEFAULT_COLOR, icon: '' }
const draft = ref<ProjectDraft>(empty)
const template = ref<ProjectTemplate>('family')
const cannotCreate = computed(
  () => props.pausedReason !== null || props.isCreating || draft.value.name.trim() === '',
)

watch(isOpen, (value) => {
  // A create still on its way keeps the form, so it can't be sent a second time.
  if (!value || props.isCreating) return
  draft.value = empty
  template.value = 'family'
})

function submit(): void {
  if (cannotCreate.value) return
  const { name, color, icon } = draft.value
  emit('create', {
    name: name.trim(),
    template: template.value,
    color,
    icon: icon.trim() || null,
  })
}
</script>

<template>
  <BottomSheet v-model:open="isOpen" title="New project">
    <form :id="`${id}-form`" class="flex flex-col gap-4" @submit.prevent="submit">
      <ProjectFields v-model="draft" :is-read-only="pausedReason !== null || isCreating" />
      <fieldset :disabled="pausedReason !== null || isCreating">
        <legend class="mb-1 text-sm font-semibold">Template</legend>
        <label v-for="option in TEMPLATE_IDS" :key="option" class="flex min-h-11 gap-2 py-1">
          <input
            v-model="template"
            type="radio"
            :name="`${id}-template`"
            :value="option"
            class="mt-1 size-4 shrink-0"
          />
          <span>
            <span class="block">{{ PROJECT_TEMPLATES[option].label }}</span>
            <span class="block text-sm text-neutral-700 dark:text-neutral-300">
              {{ PROJECT_TEMPLATES[option].columns.join(', ') }}
            </span>
          </span>
        </label>
      </fieldset>
    </form>
    <template #footer>
      <p v-if="pausedReason" :id="`${id}-paused`" class="mb-2 text-sm">
        Changes paused: {{ pausedReason }}.
      </p>
      <p v-if="error" role="alert" class="mb-2 text-sm text-danger-text dark:text-danger-text-dark">
        {{ error }}
      </p>
      <button
        type="submit"
        :form="`${id}-form`"
        class="min-h-11 w-full rounded-lg bg-accent px-4 font-semibold text-white disabled:opacity-50 dark:bg-accent-dark dark:text-neutral-900"
        :disabled="cannotCreate"
        :aria-describedby="pausedReason ? `${id}-paused` : undefined"
      >
        {{ isCreating ? 'Creating…' : 'Create project' }}
      </button>
    </template>
  </BottomSheet>
</template>
