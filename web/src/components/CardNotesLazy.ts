// CardNotes, fetched on first use so the board does not carry the Markdown renderer and sanitizer.
import { defineAsyncComponent } from 'vue'

export default defineAsyncComponent(() => import('@/components/CardNotes.vue'))
