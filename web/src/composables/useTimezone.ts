// The timezone dates are shown in: the profile's, or the browser's until there is a usable one.
import { computed, type ComputedRef } from 'vue'
import { browserTimeZone, isValidTimeZone } from '@/lib/dates'
import { useMeStore } from '@/stores/me'

export function useTimezone(): ComputedRef<string> {
  const me = useMeStore()
  return computed(() => {
    const { state } = me
    if (state.status === 'ready' && isValidTimeZone(state.data.timezone)) {
      return state.data.timezone
    }
    return browserTimeZone()
  })
}
