<script setup lang="ts">
// Avatar button with an accessible menu: Settings and Sign out. Esc closes and returns focus.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { RouterLink } from 'vue-router'

const props = defineProps<{ label: string; avatarUrl: string | null }>()
const emit = defineEmits<{ signOut: [] }>()

const isOpen = ref(false)
const root = useTemplateRef<HTMLElement>('root')
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const menu = useTemplateRef<HTMLElement>('menu')

const initial = computed(() => (props.label.trim()[0] ?? '?').toUpperCase())

function items(): HTMLElement[] {
  return Array.from(menu.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
}

async function open(): Promise<void> {
  isOpen.value = true
  await nextTick()
  items()[0]?.focus()
}

function close(shouldRestoreFocus: boolean): void {
  isOpen.value = false
  if (shouldRestoreFocus) trigger.value?.focus()
}

function toggle(): void {
  if (isOpen.value) close(true)
  else open().catch(() => undefined)
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    return close(true)
  }
  if (event.key === 'Tab') return close(false)
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const list = items()
  const current = list.findIndex((item) => item === document.activeElement)
  const step = event.key === 'ArrowDown' ? 1 : -1
  list[(current + step + list.length) % list.length]?.focus()
}

function onDocumentPointerDown(event: Event): void {
  if (isOpen.value && event.target instanceof Node && !root.value?.contains(event.target)) {
    close(false)
  }
}

function onSignOut(): void {
  close(false)
  emit('signOut')
}

onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointerDown))
</script>

<template>
  <div ref="root" class="relative">
    <button
      ref="trigger"
      type="button"
      aria-haspopup="menu"
      :aria-expanded="isOpen"
      :aria-label="`Account menu for ${label}`"
      class="flex size-11 items-center justify-center overflow-hidden rounded-full bg-neutral-200 font-semibold text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 dark:bg-neutral-700 dark:text-neutral-100"
      @click="toggle"
    >
      <img v-if="avatarUrl" :src="avatarUrl" alt="" class="size-full object-cover" />
      <span v-else aria-hidden="true">{{ initial }}</span>
    </button>
    <div
      v-if="isOpen"
      ref="menu"
      role="menu"
      aria-label="Account"
      class="absolute right-0 z-20 mt-2 flex min-w-44 flex-col rounded-lg border border-neutral-300 bg-white p-1 shadow-lg dark:border-neutral-600 dark:bg-neutral-800"
      @keydown="onMenuKeydown"
    >
      <RouterLink
        to="/settings"
        role="menuitem"
        class="flex min-h-11 items-center rounded-md px-3 hover:bg-neutral-100 dark:hover:bg-neutral-700"
        @click="close(false)"
      >
        Settings
      </RouterLink>
      <button
        type="button"
        role="menuitem"
        class="flex min-h-11 items-center rounded-md px-3 text-left hover:bg-neutral-100 dark:hover:bg-neutral-700"
        @click="onSignOut"
      >
        Sign out
      </button>
    </div>
  </div>
</template>
