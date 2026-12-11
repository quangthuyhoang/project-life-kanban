<script setup lang="ts">
// Placeholder Today screen with a temporary Sign out button; the app shell issue (#19) replaces it.
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()
const router = useRouter()

async function signOut(): Promise<void> {
  await auth.signOut()
  await router.replace({ name: 'sign-in' })
}
</script>

<template>
  <h1 class="text-2xl font-semibold">Today</h1>
  <button
    type="button"
    class="mt-4 min-h-11 rounded-lg border border-current px-4"
    @click="signOut"
  >
    Sign out
  </button>
</template>
