<script setup lang="ts">
// The board header's "Activity" button and the sheet with the project's history, for every member.
import { ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import ActivityFeed from '@/components/ActivityFeed.vue'
import BottomSheet from '@/components/BottomSheet.vue'
import { useAuthStore } from '@/stores/auth'

defineProps<{ projectId: string }>()

const auth = useAuthStore()
const isOpen = ref(false)

// The sheet has no entry in the history, so Back closes it and stays on the board.
function mayNavigate(): boolean {
  if (!isOpen.value || !auth.isSignedIn) return true
  isOpen.value = false
  return false
}
onBeforeRouteUpdate(mayNavigate)
onBeforeRouteLeave(mayNavigate)
</script>

<template>
  <button
    type="button"
    aria-haspopup="dialog"
    class="min-h-11 rounded-lg border border-neutral-400 px-4"
    @click="isOpen = true"
  >
    Activity
  </button>
  <BottomSheet v-model:open="isOpen" title="Project activity">
    <ActivityFeed :project-id="projectId" :card-id="null" />
  </BottomSheet>
</template>
