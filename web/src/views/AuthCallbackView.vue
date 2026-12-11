<script setup lang="ts">
// OAuth / magic-link landing: waits for supabase-js to exchange ?code=, then returns the user.
import { onBeforeUnmount, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { DEFAULT_REDIRECT, consumeRedirect, toSafeRedirect } from '@/lib/redirect'

const TIMEOUT_MS = 10_000

const auth = useAuthStore()
const { ready, isSignedIn } = storeToRefs(auth)
const route = useRoute()
const router = useRouter()

function failToSignIn(): void {
  router.replace({ name: 'sign-in', query: { error: 'callback' } }).catch(() => undefined)
}

// Safety net only: normally the watcher below decides as soon as init() has resolved.
const timer = window.setTimeout(() => {
  if (!isSignedIn.value) failToSignIn()
}, TIMEOUT_MS)

const stop = watch(
  [ready, isSignedIn],
  ([isReady, signedIn]) => {
    if (!isReady) return
    window.clearTimeout(timer)
    // init() resolved after supabase-js tried the ?code= exchange, so no session means it failed.
    if (!signedIn) return failToSignIn()
    const target = consumeRedirect() ?? toSafeRedirect(route.query.redirect) ?? DEFAULT_REDIRECT
    router.replace(target).catch(() => undefined)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  window.clearTimeout(timer)
  stop()
})
</script>

<template>
  <div role="status" aria-live="polite" class="flex items-center gap-3 pt-16">
    <span
      aria-hidden="true"
      class="size-5 animate-spin rounded-full border-2 border-current border-t-transparent motion-reduce:animate-none"
    ></span>
    <span>Signing you in…</span>
  </div>
</template>
