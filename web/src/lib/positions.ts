// Float positions of cards within a column. The server renumbers a column when gaps get too small.

/** Mirrors POSITION_STEP in api/app/services/card_order.py. */
export const POSITION_STEP = 1000

/** A position after every one given. */
export function endPosition(positions: readonly number[]): number {
  if (positions.length === 0) return POSITION_STEP
  return positions.reduce((last, position) => Math.max(last, position)) + POSITION_STEP
}

/** A position between two neighbours; null means there is none on that side. */
export function positionBetween(before: number | null, after: number | null): number {
  if (before === null) return after === null ? POSITION_STEP : after - POSITION_STEP
  if (after === null) return before + POSITION_STEP
  return (before + after) / 2
}
