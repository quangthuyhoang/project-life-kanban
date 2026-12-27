<script setup lang="ts">
// Name, colour and icon of a project, shared by "New project" and the project's settings.
import { computed, useId } from 'vue'
import { PALETTE } from '@/lib/palette'
import { ICON_MAX_LENGTH, ICON_SUGGESTIONS, PROJECT_NAME_MAX_LENGTH } from '@/lib/projectForm'
import type { ProjectDraft } from '@/lib/projectForm'

const props = defineProps<{ modelValue: ProjectDraft; isReadOnly: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [draft: ProjectDraft] }>()

const id = useId()

// A colour chosen elsewhere stays on offer until another is picked, also while trying one out.
const initialColor = props.modelValue.color
const colors = computed(() => {
  const custom = [initialColor, props.modelValue.color].find(
    (value) => !PALETTE.some((color) => color.value === value.toLowerCase()),
  )
  return custom === undefined ? PALETTE : [{ name: 'Custom', value: custom }, ...PALETTE]
})

function set(changes: Partial<ProjectDraft>): void {
  emit('update:modelValue', { ...props.modelValue, ...changes })
}

function onInput(field: 'name' | 'icon', event: Event): void {
  if (event.target instanceof HTMLInputElement) set({ [field]: event.target.value })
}

const INPUT =
  'min-h-11 rounded-lg border border-neutral-400 bg-white px-3 text-base dark:bg-neutral-900'
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex flex-col gap-1">
      <label :for="`${id}-name`" class="text-sm font-semibold">Name</label>
      <input
        :id="`${id}-name`"
        type="text"
        autocomplete="off"
        :maxlength="PROJECT_NAME_MAX_LENGTH"
        :readonly="isReadOnly"
        :value="modelValue.name"
        :class="INPUT"
        @input="onInput('name', $event)"
      />
    </div>

    <fieldset :disabled="isReadOnly">
      <legend class="mb-1 text-sm font-semibold">Colour</legend>
      <div class="grid grid-cols-3 gap-x-2 md:grid-cols-4">
        <label v-for="color in colors" :key="color.value" class="flex min-h-11 items-center gap-2">
          <input
            type="radio"
            :name="`${id}-color`"
            :value="color.value"
            :checked="color.value.toLowerCase() === modelValue.color.toLowerCase()"
            class="size-4 shrink-0"
            @change="set({ color: color.value })"
          />
          <span
            aria-hidden="true"
            class="size-4 shrink-0 rounded-full"
            :style="{ backgroundColor: color.value }"
          ></span>
          <span class="text-sm">{{ color.name }}</span>
        </label>
      </div>
    </fieldset>

    <div class="flex flex-col gap-1">
      <label :for="`${id}-icon`" class="text-sm font-semibold">Icon (optional)</label>
      <input
        :id="`${id}-icon`"
        type="text"
        autocomplete="off"
        placeholder="An emoji or a few letters"
        :maxlength="ICON_MAX_LENGTH"
        :readonly="isReadOnly"
        :value="modelValue.icon"
        :class="INPUT"
        @input="onInput('icon', $event)"
      />
      <div class="flex flex-wrap gap-1">
        <button
          v-for="suggestion in ICON_SUGGESTIONS"
          :key="suggestion.icon"
          type="button"
          class="size-11 rounded-lg border border-neutral-400 text-lg disabled:opacity-50"
          :aria-label="`Use ${suggestion.name} icon`"
          :aria-pressed="modelValue.icon === suggestion.icon"
          :disabled="isReadOnly"
          @click="set({ icon: suggestion.icon })"
        >
          {{ suggestion.icon }}
        </button>
      </div>
    </div>
  </div>
</template>
