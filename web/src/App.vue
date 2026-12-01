<script setup lang="ts">
// Root component: minimal layout around the routed view.
import { RouterView } from 'vue-router'
</script>

<template>
  <main class="min-h-screen p-4">
    <RouterView />
  </main>
</template>
