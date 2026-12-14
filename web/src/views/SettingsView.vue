<script setup lang="ts">
// Settings screen: profile fields, API connection details and Sign out.
import { computed, onMounted } from 'vue'
import { storeToRefs } from 'pinia'
import { config } from '@/config'
import { useSignOut } from '@/composables/useSignOut'
import { useMeStore } from '@/stores/me'
import { useServerStatusStore } from '@/stores/serverStatus'

const me = useMeStore()
const { state } = storeToRefs(me)
const { effectiveStatus: status, lastCheckedAt } = storeToRefs(useServerStatusStore())
const { signOut, errorMessage } = useSignOut()

const STATUS_LABEL = {
  unknown: 'Checking…',
  online: 'Online',
  degraded: 'Degraded',
  offline: 'Offline',
} as const
const statusLabel = computed(() => STATUS_LABEL[status.value])

onMounted(() => {
  me.load().catch(() => undefined)
})
</script>

<template>
  <h1 class="text-2xl font-semibold">Settings</h1>

  <section aria-labelledby="profile-heading" class="mt-6">
    <h2 id="profile-heading" class="text-lg font-semibold">Profile</h2>
    <p v-if="state.status === 'loading' || state.status === 'idle'" role="status" class="mt-2">
      Loading profile…
    </p>
    <div
      v-else-if="state.status === 'error'"
      role="alert"
      class="mt-2 flex flex-col items-start gap-3"
    >
      <p>Error: {{ state.error }}</p>
      <p v-if="state.isSessionRejected">
        The server couldn't verify your sign-in. Changes are paused.
      </p>
      <button
        v-if="!state.isProfileMissing"
        type="button"
        class="min-h-11 rounded-lg border border-current px-4"
        @click="me.load()"
      >
        Retry
      </button>
    </div>
    <div v-else>
      <img
        v-if="state.data.avatar_url"
        :src="state.data.avatar_url"
        :alt="`Avatar of ${state.data.display_name}`"
        class="mt-2 size-16 rounded-full object-cover"
      />
      <span
        v-else
        aria-hidden="true"
        class="mt-2 flex size-16 items-center justify-center rounded-full bg-neutral-200 text-2xl font-semibold text-neutral-900 dark:bg-neutral-700 dark:text-neutral-100"
        >{{ (state.data.display_name.trim()[0] ?? '?').toUpperCase() }}</span
      >
      <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt class="font-medium">Name</dt>
        <dd>{{ state.data.display_name }}</dd>
        <dt class="font-medium">Email</dt>
        <dd>{{ state.data.email ?? 'Not available' }}</dd>
        <dt class="font-medium">Timezone</dt>
        <dd>{{ state.data.timezone }}</dd>
      </dl>
    </div>
  </section>

  <section aria-labelledby="api-heading" class="mt-6">
    <h2 id="api-heading" class="text-lg font-semibold">Connection</h2>
    <dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      <dt class="font-medium">API</dt>
      <dd class="break-all">{{ config.apiBaseUrl }}</dd>
      <dt class="font-medium">Status</dt>
      <dd>{{ statusLabel }}</dd>
      <template v-if="lastCheckedAt">
        <dt class="font-medium">Last checked</dt>
        <dd>{{ lastCheckedAt.toLocaleTimeString() }}</dd>
      </template>
    </dl>
  </section>

  <p v-if="errorMessage" role="alert" class="mt-6">Error: {{ errorMessage }}</p>
  <button
    type="button"
    class="mt-6 min-h-11 rounded-lg border border-current px-4"
    @click="signOut"
  >
    Sign out
  </button>
</template>
