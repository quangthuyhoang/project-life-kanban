// One activity feed (a card's or a project's) as sentences, loaded when shown and refreshed on
// resume.
import { computed, watch, type ComputedRef } from 'vue'
import { useNow } from '@/composables/useNow'
import { useRefreshOnResume } from '@/composables/useRefreshOnResume'
import { useTimezone } from '@/composables/useTimezone'
import { describeEvent } from '@/lib/activity'
import { formatMoment } from '@/lib/dates'
import { useActivityStore, type Feed, type FeedScope } from '@/stores/activity'

export interface ActivityLine {
  readonly id: number
  readonly text: string
  readonly at: string
  readonly when: string
}

export interface ActivityFeed {
  readonly feed: ComputedRef<Feed>
  readonly lines: ComputedRef<readonly ActivityLine[]>
  reload: () => void
  retry: () => void
  more: () => void
}

export function useActivityFeed(scope: () => FeedScope): ActivityFeed {
  const store = useActivityStore()
  const timezone = useTimezone()
  const now = useNow()

  const feed = computed(() => store.feed(scope()))
  const lines = computed((): readonly ActivityLine[] => {
    const shown = feed.value
    if (shown.status !== 'ready') return []
    const context = { ...shown.names, timeZone: timezone.value }
    const isOneCard = scope().cardId !== null
    return shown.events.map((event) => {
      const title = event.cards ? `“${event.cards.title}”` : 'a card'
      return {
        id: event.id,
        text: describeEvent(event, context, isOneCard ? 'this' : title),
        at: event.created_at,
        when: formatMoment(event.created_at, timezone.value, now.value) ?? '',
      }
    })
  })

  function reload(): void {
    store.load(scope()).catch(() => undefined)
  }

  watch(() => [scope().projectId, scope().cardId], reload, { immediate: true })
  useRefreshOnResume(() => store.load(scope()))

  return {
    feed,
    lines,
    reload,
    retry: () => void store.retry(scope()).catch(() => undefined),
    more: () => void store.loadMore(scope()).catch(() => undefined),
  }
}
