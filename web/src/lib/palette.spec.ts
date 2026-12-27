// The palette keeps its promise: every colour stands out from every surface it is shown on.
import { describe, expect, it } from 'vitest'
import { DEFAULT_COLOR, PALETTE } from '@/lib/palette'

// White, neutral-100, neutral-900 and neutral-800.
const SURFACES = ['#ffffff', '#f5f5f5', '#171717', '#262626']

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}

describe('PALETTE', () => {
  it.each(PALETTE)('$name is at least 3:1 on every surface', ({ value }) => {
    for (const surface of SURFACES) expect(contrast(value, surface)).toBeGreaterThanOrEqual(3)
  })

  it('has 10 to 12 colours with their own names, the database default among them', () => {
    expect(PALETTE.length).toBeGreaterThanOrEqual(10)
    expect(PALETTE.length).toBeLessThanOrEqual(12)
    expect(new Set(PALETTE.map((color) => color.name)).size).toBe(PALETTE.length)
    expect(PALETTE.map((color) => color.value)).toContain(DEFAULT_COLOR)
  })
})
