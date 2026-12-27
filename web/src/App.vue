<script setup lang="ts">
// Root component: wraps signed-in screens in the app shell, starts them afresh when the user
// changes, runs server-status polling and shows the PWA update prompt on every route.
import { computed, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { getActivePinia, storeToRefs } from 'pinia'
import AppShell from '@/components/AppShell.vue'
import UpdatePrompt from '@/components/UpdatePrompt.vue'
import { useServerStatusPolling } from '@/composables/useServerStatusPolling'
import { useSignOut } from '@/composables/useSignOut'
import { DEFAULT_REDIRECT, toSafeRedirect } from '@/lib/redirect'
import FailureCentre from '@/views/FailureCentre.vue'
import { useMeStore } from '@/stores/me'
import { useServerStatusStore } from '@/stores/serverStatus'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const pinia = getActivePinia()
const serverStatus = useServerStatusStore()
const { effectiveStatus, isSessionRejected } = storeToRefs(serverStatus)
const { user } = storeToRefs(auth)
const { signOut } = useSignOut()

useServerStatusPolling()

const userId = computed(() => user.value?.id ?? null)
// Looked up per user, never held: the data stores are replaced when the user changes (appPinia.ts).
const meState = computed(() => (userId.value === null ? null : useMeStore(pinia).state))

// Screens that need a signed-in user get the shell; sign-in and callback stay bare.
const hasShell = computed(() => route.meta.requiresAuth === true)
const userLabel = computed(() =>
  meState.value?.status === 'ready'
    ? meState.value.data.display_name
    : (user.value?.email ?? 'You'),
)
const avatarUrl = computed(() =>
  meState.value?.status === 'ready' ? meState.value.data.avatar_url : null,
)

// The session can start or end without this tab navigating: signed in or out in another tab, or
// expired. The route is watched too, since the session can be rejected before the first navigation
// has arrived.
watch([userId, () => route.name], ([id]) => {
  if (id === null && hasShell.value) {
    router.replace({ name: 'sign-in', query: { redirect: route.fullPath } }).catch(() => undefined)
  } else if (id !== null && route.name === 'sign-in') {
    // The saved redirect is left for the tab that is finishing the sign-in (AuthCallbackView).
    router.replace(toSafeRedirect(route.query.redirect) ?? DEFAULT_REDIRECT).catch(() => undefined)
  }
})

function retry(): void {
  serverStatus.check().catch(() => undefined)
  // /health can't clear a rejected session; an authenticated call can.
  if (isSessionRejected.value) {
    useMeStore(pinia)
      .load()
      .catch(() => undefined)
  }
}
</script>

<template>
  <!-- With nobody signed in, a protected screen renders nothing while it is being left. -->
  <AppShell
    v-if="hasShell && userId"
    :user-label="userLabel"
    :avatar-url="avatarUrl"
    :server-status="effectiveStatus"
    :is-session-rejected="isSessionRejected"
    :is-full-height="route.meta.isFullHeight === true"
    :parent-tab="route.meta.parentTab"
    @sign-out="signOut"
    @retry="retry"
  >
    <template #notices>
      <FailureCentre :key="userId" />
    </template>
    <!-- Keyed by user, so the screen remounts and loads its data again for a new one. -->
    <RouterView :key="userId" />
  </AppShell>
  <main v-else-if="!hasShell" class="min-h-dvh p-4">
    <RouterView />
  </main>
  <UpdatePrompt :above-tab-bar="hasShell" />
</template>
