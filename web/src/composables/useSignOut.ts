// Sign-out action shared by the avatar menu and Settings: signs out, then goes to sign-in.
import { ref, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

export function useSignOut(): { signOut: () => Promise<void>; errorMessage: Ref<string | null> } {
  const auth = useAuthStore()
  const router = useRouter()
  const errorMessage = ref<string | null>(null)

  async function signOut(): Promise<void> {
    errorMessage.value = null
    const result = await auth.signOut()
    if (!result.ok) {
      errorMessage.value = 'Could not sign out. Please try again.'
      return
    }
    await router.replace({ name: 'sign-in' })
  }

  return { signOut, errorMessage }
}
