<script setup lang="ts">
// App chrome: top bar with avatar menu, offline banner, bottom tabs on phones, sidebar from md up.
import { RouterLink } from 'vue-router'
import AvatarMenu from '@/components/AvatarMenu.vue'
import NavIcon, { type IconName } from '@/components/NavIcon.vue'
import OfflineBanner from '@/components/OfflineBanner.vue'
import type { ServerState } from '@/stores/serverStatus'

defineProps<{
  userLabel: string
  avatarUrl: string | null
  serverStatus: ServerState
  isSessionRejected: boolean
}>()
defineEmits<{ signOut: []; retry: [] }>()

const TABS: readonly { readonly to: string; readonly label: string; readonly icon: IconName }[] = [
  { to: '/today', label: 'Today', icon: 'today' },
  { to: '/projects', label: 'Projects', icon: 'projects' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
]
</script>

<template>
  <div class="min-h-dvh">
    <header
      class="sticky top-0 z-10 border-b md:static border-neutral-300 bg-white dark:border-neutral-700 dark:bg-neutral-900"
    >
      <div class="flex items-center justify-between px-4 pt-[env(safe-area-inset-top)]">
        <span class="py-3 text-lg font-semibold">Life Kanban</span>
        <AvatarMenu :label="userLabel" :avatar-url="avatarUrl" @sign-out="$emit('signOut')" />
      </div>
      <OfflineBanner
        :status="serverStatus"
        :is-session-rejected="isSessionRejected"
        @retry="$emit('retry')"
      />
    </header>

    <div class="md:flex md:items-start">
      <nav
        aria-label="Main"
        class="fixed inset-x-0 bottom-0 z-10 flex border-t border-neutral-300 bg-white pb-[env(safe-area-inset-bottom)] md:sticky md:inset-x-auto md:top-0 md:bottom-auto md:w-56 md:shrink-0 md:flex-col md:border-t-0 md:border-r md:pb-0 dark:border-neutral-700 dark:bg-neutral-900"
      >
        <RouterLink
          v-for="tab in TABS"
          :key="tab.to"
          :to="tab.to"
          class="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs text-neutral-700 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:-outline-offset-2 md:min-h-12 md:flex-none md:flex-row md:justify-start md:gap-3 md:px-4 md:text-base dark:text-neutral-300 dark:hover:bg-neutral-800"
          active-class="font-semibold text-accent! dark:text-accent-dark! border-t-2 border-current md:border-t-0 md:border-l-4"
        >
          <NavIcon :name="tab.icon" />
          <span>{{ tab.label }}</span>
        </RouterLink>
      </nav>

      <main class="min-w-0 flex-1 p-4 pb-24 md:pb-4">
        <slot />
      </main>
    </div>
  </div>
</template>
