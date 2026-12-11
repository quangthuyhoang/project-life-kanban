<script setup lang="ts">
// Sign-in screen: Google in production, plus an email magic link form in local dev.
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useAuthStore, type AuthResult } from '@/stores/auth'
import { saveRedirect } from '@/lib/redirect'

const auth = useAuthStore()
const route = useRoute()
const isDev = import.meta.env.DEV

const email = ref('')
const isBusy = ref(false)
const errorMessage = ref<string | null>(null)
const isLinkSent = ref(false)

const shownError = computed(
  () =>
    errorMessage.value ??
    (route.query.error === 'callback'
      ? 'We could not finish signing you in. Please try again.'
      : null),
)

async function run(action: () => Promise<AuthResult>): Promise<boolean> {
  isBusy.value = true
  errorMessage.value = null
  saveRedirect(route.query.redirect)
  const result = await action()
  isBusy.value = false
  if (result.ok) return true
  errorMessage.value = 'Sign-in failed. Please try again.'
  return false
}

async function onGoogle(): Promise<void> {
  await run(() => auth.signInWithGoogle())
}

async function onEmail(): Promise<void> {
  isLinkSent.value = await run(() => auth.signInWithEmail(email.value.trim()))
}
</script>

<template>
  <div class="mx-auto flex max-w-sm flex-col gap-6 pt-16">
    <header>
      <h1 class="text-3xl font-semibold">Life Kanban</h1>
      <p class="mt-1 text-neutral-600 dark:text-neutral-400">Your life, one board at a time.</p>
    </header>

    <p v-if="shownError" role="alert" class="rounded-lg border border-current p-3">
      Error: {{ shownError }}
    </p>

    <button
      type="button"
      class="min-h-12 rounded-lg bg-neutral-900 px-4 font-medium text-white disabled:opacity-60 dark:bg-white dark:text-neutral-900"
      :disabled="isBusy"
      @click="onGoogle"
    >
      Continue with Google
    </button>

    <form v-if="isDev" class="flex flex-col gap-2" @submit.prevent="onEmail">
      <label for="dev-email" class="font-medium">Email magic link (local dev)</label>
      <input
        id="dev-email"
        v-model="email"
        type="email"
        required
        autocomplete="email"
        class="min-h-11 rounded-lg border border-neutral-400 bg-transparent px-3"
      />
      <button
        type="submit"
        class="min-h-11 rounded-lg border border-current px-4 disabled:opacity-60"
        :disabled="isBusy"
      >
        Send magic link
      </button>
      <p class="text-sm text-neutral-600 dark:text-neutral-400">
        Open http://127.0.0.1:54324 to click the link
      </p>
      <p v-if="isLinkSent" role="status">Link sent. Check the local inbox.</p>
    </form>
  </div>
</template>
