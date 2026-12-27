<script setup lang="ts">
// App chrome: top bar with avatar menu, offline banner, bottom tabs on phones, sidebar from md up.
import { useTemplateRef, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import AvatarMenu from '@/components/AvatarMenu.vue'
import NavIcon, { type IconName } from '@/components/NavIcon.vue'
import OfflineBanner from '@/components/OfflineBanner.vue'
import type { ServerState } from '@/stores/serverStatus'

defineProps<{
  userLabel: string
  avatarUrl: string | null
  serverStatus: ServerState
  isSessionRejected: boolean
  /** Fill the viewport so the screen scrolls its own areas instead of the page. */
  isFullHeight?: boolean
  /** Tab of the section the current screen sits below. */
  parentTab?: string
}>()
defineEmits<{ signOut: []; retry: [] }>()

const route = useRoute()
const main = useTemplateRef<HTMLElement>('main')

// `main` outlives the route and scrolls on full-height screens, so a new screen would open at the
// last one's offset. This runs before the DOM updates, while `main` can still be scrolled. Only the
// path counts: a query or hash change stays on the same screen.
watch(
  () => route.path,
  () => {
    if (main.value) main.value.scrollTop = 0
  },
)

const ACTIVE_TAB =
  'font-semibold text-accent! dark:text-accent-dark! border-t-2 border-current md:border-t-0 md:border-l-4'

const TABS: readonly { readonly to: string; readonly label: string; readonly icon: IconName }[] = [
  { to: '/today', label: 'Today', icon: 'today' },
  { to: '/projects', label: 'Projects', icon: 'projects' },
  { to: '/settings', label: 'Settings', icon: 'settings' },
]
</script>

<template>
  <div class="min-h-dvh" :class="{ 'tall:flex tall:h-dvh tall:flex-col': isFullHeight }">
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
      <!-- In the header: in sight on every screen, and clear of the tab bar. -->
      <slot name="notices" />
    </header>

    <div
      class="md:flex md:items-start"
      :class="{
        'tall:flex tall:min-h-0 tall:flex-1 tall:flex-col md:tall:flex-row md:tall:items-stretch':
          isFullHeight,
      }"
    >
      <nav
        aria-label="Main"
        class="fixed inset-x-0 bottom-0 z-10 flex border-t border-neutral-300 bg-white pb-[env(safe-area-inset-bottom)] md:sticky md:inset-x-auto md:top-0 md:bottom-auto md:w-56 md:shrink-0 md:flex-col md:border-t-0 md:border-r md:pb-0 dark:border-neutral-700 dark:bg-neutral-900"
        :class="{ 'tall:static tall:order-last tall:shrink-0 md:tall:order-none': isFullHeight }"
      >
        <RouterLink
          v-for="tab in TABS"
          :key="tab.to"
          :to="tab.to"
          class="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs text-neutral-700 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:-outline-offset-2 md:min-h-12 md:flex-none md:flex-row md:justify-start md:gap-3 md:px-4 md:text-base dark:text-neutral-300 dark:hover:bg-neutral-800"
          :active-class="ACTIVE_TAB"
          :class="tab.to === parentTab ? ACTIVE_TAB : undefined"
          v-bind="tab.to === parentTab ? { 'aria-current': 'true' } : {}"
        >
          <NavIcon :name="tab.icon" />
          <span>{{ tab.label }}</span>
        </RouterLink>
      </nav>

      <main
        ref="main"
        class="min-w-0 flex-1 p-4 pb-24 md:pb-4"
        :class="{
          'tall:flex tall:min-h-0 tall:flex-col tall:overflow-y-auto tall:pb-2 md:tall:pb-[max(0.5rem,env(safe-area-inset-bottom))]':
            isFullHeight,
        }"
      >
        <slot />
      </main>
    </div>
  </div>
</template>
