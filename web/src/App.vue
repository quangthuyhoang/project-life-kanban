<script setup lang="ts">
// Root component: wraps signed-in screens in the app shell, runs server-status polling and
// shows the PWA update prompt on every route.
import { computed } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { storeToRefs } from 'pinia'
import AppShell from '@/components/AppShell.vue'
import UpdatePrompt from '@/components/UpdatePrompt.vue'
import { useServerStatusPolling } from '@/composables/useServerStatusPolling'
import { useSignOut } from '@/composables/useSignOut'
import { useMeStore } from '@/stores/me'
import { useServerStatusStore } from '@/stores/serverStatus'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const auth = useAuthStore()
const me = useMeStore()
const serverStatus = useServerStatusStore()
const { state: meState } = storeToRefs(me)
const { effectiveStatus, isSessionRejected } = storeToRefs(serverStatus)
const { user } = storeToRefs(auth)
const { signOut } = useSignOut()

useServerStatusPolling()

// Screens that need a signed-in user get the shell; sign-in and callback stay bare.
const hasShell = computed(() => route.meta.requiresAuth === true)
const userLabel = computed(() =>
  meState.value.status === 'ready' ? meState.value.data.display_name : (user.value?.email ?? 'You'),
)
const avatarUrl = computed(() =>
  meState.value.status === 'ready' ? meState.value.data.avatar_url : null,
)

function retry(): void {
  serverStatus.check().catch(() => undefined)
  // /health can't clear a rejected session; an authenticated call can.
  if (isSessionRejected.value) me.load().catch(() => undefined)
}
</script>

<template>
  <AppShell
    v-if="hasShell"
    :user-label="userLabel"
    :avatar-url="avatarUrl"
    :server-status="effectiveStatus"
    :is-session-rejected="isSessionRejected"
    :is-full-height="route.meta.isFullHeight === true"
    :parent-tab="route.meta.parentTab"
    @sign-out="signOut"
    @retry="retry"
  >
    <RouterView />
  </AppShell>
  <main v-else class="min-h-dvh p-4">
    <RouterView />
  </main>
  <UpdatePrompt :above-tab-bar="hasShell" />
</template>
