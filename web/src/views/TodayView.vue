<script setup lang="ts">
// Placeholder Today screen with a temporary Sign out button; the app shell issue (#19) replaces it.
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()
const router = useRouter()

const errorMessage = ref<string | null>(null)

async function signOut(): Promise<void> {
  const result = await auth.signOut()
  if (!result.ok) {
    errorMessage.value = 'Could not sign out. Please try again.'
    return
  }
  await router.replace({ name: 'sign-in' })
}
</script>

<template>
  <h1 class="text-2xl font-semibold">Today</h1>
  <p v-if="errorMessage" role="alert" class="mt-2">Error: {{ errorMessage }}</p>
  <button
    type="button"
    class="mt-4 min-h-11 rounded-lg border border-current px-4"
    @click="signOut"
  >
    Sign out
  </button>
</template>
