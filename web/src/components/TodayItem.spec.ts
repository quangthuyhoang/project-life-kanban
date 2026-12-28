// Tests for a Today row: what a finger's movements do (swipe, scroll, tap), its buttons and menu.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import TodayItem from '@/components/TodayItem.vue'
import { candidate } from '@/stores/today.fixtures'
import type { TodayCandidate } from '@/api/types'

enableAutoUnmount(afterEach)

let view: VueWrapper

function row(
  item: Partial<TodayCandidate> = {},
  props: { pausedNoticeId?: string | null; canFinish?: boolean; isLifted?: boolean } = {},
  menuOpen = false,
): VueWrapper {
  view = mount(TodayItem, {
    attachTo: document.body,
    props: {
      item: candidate(item),
      timezone: 'UTC',
      now: new Date('2026-12-26T18:00:00Z'),
      pausedNoticeId: null,
      canFinish: true,
      isFirst: false,
      isLast: false,
      isSaving: false,
      isLifted: false,
      menuOpen,
      ...props,
    },
  })
  return view
}

interface Point {
  readonly x: number
  readonly y?: number
  readonly id?: number
  readonly pointerType?: string
  readonly isPrimary?: boolean
  /** When, in ms. By default the finger moves slowly, so that only distance counts. */
  readonly at?: number
}

let clock = 0

function pointer(type: string, point: Point): void {
  const { x, y = 300, id = 1, pointerType = 'touch', isPrimary = true } = point
  clock = point.at ?? clock + 1000
  const event = new PointerEvent(type, {
    bubbles: true,
    clientX: x,
    clientY: y,
    pointerId: id,
    pointerType,
    isPrimary,
  })
  Object.defineProperty(event, 'timeStamp', { value: clock })
  view.element.dispatchEvent(event)
}

/** A finger down at the first point, through the others, and up at the last. */
async function drag(first: Point, ...rest: Point[]): Promise<void> {
  pointer('pointerdown', first)
  for (const point of rest) pointer('pointermove', point)
  pointer('pointerup', rest.at(-1) ?? first)
  await view.vm.$nextTick()
}

const outcome = (): string[] =>
  ['done', 'tomorrow'].filter((name) => view.emitted(name) !== undefined)

/** How far the row has slid. */
const offset = (): string =>
  view.get<HTMLElement>('[data-row]').element.style.getPropertyValue('--swipe')
function click(selector: string, detail = 1): void {
  // Vue ignores an event stamped in the same millisecond as the listener was attached, and the
  // row's capture listener is the first to stamp a click.
  vi.setSystemTime(Date.now() + 5)
  view.get(selector).element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail }))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  window.innerWidth = 390
})
afterEach(() => vi.useRealTimers())

describe('swiping', () => {
  it.each([
    ['right past the threshold', [{ x: 100 }, { x: 120 }, { x: 200 }], ['done']],
    ['left past the threshold', [{ x: 200 }, { x: 180 }, { x: 100 }], ['tomorrow']],
    ['slowly, below the threshold', [{ x: 100 }, { x: 165 }], []],
    ['slowly, just past the threshold', [{ x: 100 }, { x: 174 }], ['done']],
    [
      'with a quick flick',
      [
        { x: 300, at: 5000 },
        { x: 280, at: 5030 },
        { x: 240, at: 5080 },
      ],
      ['tomorrow'],
    ],
    [
      'with a twitch, however quick',
      [
        { x: 300, at: 5000 },
        { x: 285, at: 5010 },
        { x: 276, at: 5015 },
      ],
      [],
    ],
    [
      'quickly at first, then holding still',
      [
        { x: 300, at: 5000 },
        { x: 240, at: 5080 },
        { x: 240, at: 5600 },
      ],
      [],
    ],
    [
      'far, then flicked back',
      [
        { x: 300, at: 5000 },
        { x: 150, at: 5200 },
        { x: 190, at: 5240 },
      ],
      [],
    ],
    ['far and then back', [{ x: 100 }, { x: 250 }, { x: 120 }], []],
    ['downwards first, then sideways', [{ x: 100 }, { x: 104, y: 315 }, { x: 250, y: 315 }], []],
    [
      'in an arc, as a thumb does',
      [{ x: 300 }, { x: 285, y: 312 }, { x: 150, y: 400 }],
      ['tomorrow'],
    ],
    ['steeply at first, then sideways', [{ x: 100 }, { x: 112, y: 315 }, { x: 250, y: 330 }], []],
    ['more down than sideways', [{ x: 100 }, { x: 112, y: 315 }, { x: 220, y: 440 }], []],
    [
      'sideways with a wobble at the start',
      [{ x: 300 }, { x: 288 }, { x: 284, y: 320 }, { x: 180, y: 325 }],
      ['tomorrow'],
    ],
    [
      'sideways, then turning into a scroll',
      [{ x: 100 }, { x: 140 }, { x: 150, y: 400 }, { x: 260, y: 400 }],
      [],
    ],
    ['from the left edge', [{ x: 10 }, { x: 60 }, { x: 200 }], []],
    ['from the right edge', [{ x: 380 }, { x: 340 }, { x: 200 }], []],
    [
      'with a mouse',
      [
        { x: 100, pointerType: 'mouse' },
        { x: 250, pointerType: 'mouse' },
      ],
      [],
    ],
  ])('%s', async (_, [first = { x: 0 }, ...rest], expected) => {
    row()
    await drag(first, ...rest)
    expect(outcome()).toEqual(expected)
    expect(offset()).toBe('0px')
  })

  it('follows the finger and says what letting go will do, in words', async () => {
    row()
    pointer('pointerdown', { x: 100 })
    pointer('pointermove', { x: 150 })
    await view.vm.$nextTick()
    expect(offset()).toBe('50px')
    expect(view.get('[data-swipe-label]').text()).toBe('✓ Done')
    pointer('pointermove', { x: 210 })
    await view.vm.$nextTick()
    expect(view.get('[data-swipe-label]').text()).toBe('✓ Release: done')
    pointer('pointermove', { x: 40 })
    await view.vm.$nextTick()
    expect(view.get('[data-swipe-label]').text()).toBe('Tomorrow →')
  })

  it('only slides where motion is welcome', async () => {
    row()
    const slid = view.get('[data-row]')
    expect(slid.classes()).toContain('motion-safe:translate-x-(--swipe)')
    expect(slid.classes()).toContain('motion-safe:transition-transform')
    pointer('pointerdown', { x: 100 })
    pointer('pointermove', { x: 150 })
    await view.vm.$nextTick()
    // Where it doesn't slide, the label has to lie over the row to be seen.
    expect(view.get('[data-swipe-label]').classes()).toContain('motion-reduce:z-10')
  })

  it('leaves sideways movement to itself and scrolling to the browser', () => {
    expect(row().classes()).toContain('touch-pan-y')
    expect(view.classes()).toContain('select-none')
  })

  it.each([
    ['the browser takes the gesture', () => pointer('pointercancel', { x: 150 })],
    ['the page scrolls', () => window.dispatchEvent(new Event('scroll'))],
    ['a second finger lands', () => pointer('pointerdown', { x: 90, id: 2, isPrimary: false })],
  ])('gives up when %s', async (_, interrupt) => {
    row()
    pointer('pointerdown', { x: 100 })
    pointer('pointermove', { x: 150 })
    interrupt()
    pointer('pointermove', { x: 260 })
    pointer('pointerup', { x: 260 })
    await view.vm.$nextTick()
    expect(outcome()).toEqual([])
    expect(offset()).toBe('0px')
  })

  it('gives up when the row is picked up for reordering', async () => {
    row()
    pointer('pointerdown', { x: 100 })
    await view.setProps({ isLifted: true })
    pointer('pointermove', { x: 260 })
    pointer('pointerup', { x: 260 })
    expect(outcome()).toEqual([])
    click('[data-open]')
    expect(view.emitted('open')).toBeUndefined()
  })

  it.each([
    ['a done card', { done_at: '2026-12-26T17:00:00Z' }, {}],
    ['while changes are paused', {}, { pausedNoticeId: 'why' }],
  ])('does nothing on %s', async (_, item, props) => {
    row(item, props)
    await drag({ x: 100 }, { x: 150 }, { x: 250 })
    await drag({ x: 250 }, { x: 200 }, { x: 100 })
    expect(outcome()).toEqual([])
  })

  it("only goes left for a card the role can't complete", async () => {
    row({}, { canFinish: false })
    await drag({ x: 100 }, { x: 150 }, { x: 250 })
    expect(outcome()).toEqual([])
    await drag({ x: 250 }, { x: 200 }, { x: 100 })
    expect(outcome()).toEqual(['tomorrow'])
  })
})

describe('tapping', () => {
  it('opens the card', async () => {
    row()
    await drag({ x: 100 })
    click('[data-open]')
    expect(view.emitted('open')).toEqual([['c1']])
  })

  it('does not follow a swipe, but the next tap and the keyboard still work', async () => {
    row()
    await drag({ x: 100 }, { x: 150 })
    click('[data-open]')
    expect(view.emitted('open')).toBeUndefined()
    click('[data-open]', 0)
    await drag({ x: 100 })
    click('[data-open]')
    expect(view.emitted('open')).toHaveLength(2)
  })

  it('keeps the browser’s own menu away from a long press, not from a right click', async () => {
    row()
    const menu = (): boolean => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      view.element.dispatchEvent(event)
      return event.defaultPrevented
    }
    await drag({ x: 100 })
    expect(menu()).toBe(true)
    await drag({ x: 100, pointerType: 'mouse' })
    expect(menu()).toBe(false)
  })
})

describe('buttons', () => {
  it('has a button for each swipe, telling a keyboard click from a pointer one', () => {
    row()
    click('[data-done-button]')
    click('[data-tomorrow-button]', 0)
    expect(view.emitted('done')).toEqual([[false]])
    expect(view.emitted('tomorrow')).toEqual([[true]])
    expect(view.get('[data-done-button]').text()).toContain('Order boxes')
  })

  it('offers neither on a done card', () => {
    row({ done_at: '2026-12-26T17:00:00Z' }, {}, true)
    expect(view.find('[data-done-button], [data-tomorrow-button]').exists()).toBe(false)
    const labels = view.findAll('[role="group"] button').map((button) => button.text())
    expect(labels).toEqual(['Move up', 'Move down'])
  })

  it('turns everything that changes off while paused, and points at the reason', () => {
    row({ reasons: ['pinned'] }, { pausedNoticeId: 'why' }, true)
    const changing = view.findAll(
      '[data-done-button], [data-tomorrow-button], [role="group"] button',
    )
    expect(changing.length).toBe(7)
    for (const button of changing) {
      expect(button.attributes('disabled')).toBeDefined()
      expect(button.attributes('aria-describedby')).toBe('why')
    }
    // Reading still works.
    expect(view.get('[data-open]').attributes('disabled')).toBeUndefined()
    expect(view.get('[data-menu]').attributes('disabled')).toBeUndefined()
  })

  it("explains why the role can't complete a card", () => {
    row({}, { canFinish: false }, true)
    expect(view.find('[data-done-button]').exists()).toBe(false)
    expect(view.text()).toContain('Your role can’t complete this card.')
  })

  it.each([
    [['due'], false],
    [['due', 'pinned'], true],
    [['carried_over'], true],
  ])('offers Unpin for reasons %j: %s', (reasons, isOffered) => {
    row({ reasons }, {}, true)
    expect(view.findAll('button').some((button) => button.text() === 'Unpin')).toBe(isOffered)
  })

  it('says a card was carried over', () => {
    expect(row({ reasons: ['carried_over'] }).text()).toContain('From an earlier day')
  })

  it('closes the menu on Escape and gives the focus back', async () => {
    row({}, {}, true)
    await view.get('[data-move="up"]').trigger('keydown', { key: 'Escape' })
    expect(view.emitted('update:menuOpen')).toEqual([[false]])
    expect(document.activeElement).toBe(view.get('[data-menu]').element)
  })
})
