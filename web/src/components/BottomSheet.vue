<script setup lang="ts">
// Modal sheet on a native <dialog>: slides up on phones, centred from md. One open at a time.
import { onBeforeUnmount, onMounted, useId, useTemplateRef, watch } from 'vue'

defineProps<{ title: string }>()
const isOpen = defineModel<boolean>('open', { required: true })

const titleId = useId()
const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const closeButton = useTemplateRef<HTMLButtonElement>('closeButton')

let opener: HTMLElement | null = null
let isShowing = false
let isBackdropPress = false

function show(): void {
  const element = dialog.value
  if (!element || element.open) return
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
  element.showModal()
  isShowing = true
  document.documentElement.style.overflow = 'hidden'
  // showModal() normally moves focus in (honouring autofocus); make sure it did.
  if (!element.contains(document.activeElement)) closeButton.value?.focus()
}

/** Undoes what show() did to the page. Safe to call twice. */
function release(): void {
  if (!isShowing) return
  isShowing = false
  // Another sheet may have opened in the same update; leave its scroll lock alone.
  if (!document.querySelector('dialog[open]')) document.documentElement.style.overflow = ''
  if (opener?.isConnected) opener.focus()
  opener = null
}

function hide(): void {
  dialog.value?.close()
  release()
}

function requestClose(): void {
  isOpen.value = false
}

// The browser can close the dialog itself. The event arrives late, so the sheet may be open again.
function onNativeClose(): void {
  if (dialog.value?.open) return
  release()
  requestClose()
}

// A click lands on the <dialog> itself only on the backdrop, but also when a drag crosses its
// edge, so the press has to both start and end there.
function onPointerDown(event: PointerEvent): void {
  isBackdropPress = event.target === dialog.value
}

function onPointerUp(event: PointerEvent): void {
  if (event.target !== dialog.value) isBackdropPress = false
}

function onClick(event: MouseEvent): void {
  if (isBackdropPress && event.target === dialog.value) requestClose()
  isBackdropPress = false
}

watch(isOpen, (value) => (value ? show() : hide()), { flush: 'post' })
onMounted(() => {
  if (isOpen.value) show()
})
onBeforeUnmount(hide)
</script>

<template>
  <!-- .self: cancel events from inside (e.g. a file picker) bubble and must not close the sheet. -->
  <dialog
    ref="dialog"
    :aria-labelledby="titleId"
    class="mx-auto mt-auto mb-0 max-h-[85dvh] w-full max-w-full overflow-hidden rounded-t-2xl border-0 bg-white p-0 text-neutral-900 backdrop:bg-black/50 open:flex open:flex-col motion-safe:transition motion-safe:duration-200 motion-safe:starting:open:translate-y-full md:my-auto md:max-w-lg md:rounded-2xl md:motion-safe:starting:open:translate-y-4 md:motion-safe:starting:open:opacity-0 dark:bg-neutral-800 dark:text-neutral-100"
    @cancel.self.prevent="requestClose"
    @close.self="onNativeClose"
    @pointerdown="onPointerDown"
    @pointerup="onPointerUp"
    @click="onClick"
  >
    <div v-if="isOpen" class="flex min-h-0 flex-col pb-[env(safe-area-inset-bottom)] md:pb-0">
      <header class="flex items-center justify-between gap-3 py-2 pr-2 pl-4">
        <h2 :id="titleId" class="min-w-0 text-lg font-semibold break-words">{{ title }}</h2>
        <button
          ref="closeButton"
          type="button"
          aria-label="Close"
          class="flex size-11 shrink-0 items-center justify-center rounded-lg text-2xl hover:bg-neutral-100 focus-visible:outline-2 focus-visible:-outline-offset-2 dark:hover:bg-neutral-700"
          @click="requestClose"
        >
          <span aria-hidden="true">&times;</span>
        </button>
      </header>
      <div class="min-h-0 overflow-y-auto overscroll-contain px-4 pb-4">
        <slot />
      </div>
      <footer
        v-if="$slots.footer"
        class="shrink-0 border-t border-neutral-300 px-4 py-3 dark:border-neutral-700"
      >
        <slot name="footer" />
      </footer>
    </div>
  </dialog>
</template>
