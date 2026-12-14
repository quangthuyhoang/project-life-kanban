<script setup lang="ts">
// Decorative inline SVG icons for the tab bar and menus (no icon library).
export type IconName = 'today' | 'projects' | 'settings' | 'refresh'

defineProps<{ name: IconName }>()
</script>

<template>
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    class="size-6 shrink-0"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <template v-if="name === 'today'">
      <rect x="3" y="4" width="18" height="17" rx="2" />
      <path d="M8 2v4M16 2v4M3 10h18" />
    </template>
    <template v-else-if="name === 'projects'">
      <rect x="3" y="3" width="7" height="18" rx="1" />
      <rect x="14" y="3" width="7" height="11" rx="1" />
    </template>
    <template v-else-if="name === 'settings'">
      <circle cx="12" cy="12" r="3" />
      <path
        d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"
      />
    </template>
    <template v-else>
      <path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" />
    </template>
  </svg>
</template>
