// The project colours to choose from. Each is at least 3:1 against the light and the dark
// surfaces a project dot sits on (palette.spec.ts checks).

export interface PaletteColor {
  readonly name: string
  /** Lower-case #rrggbb. */
  readonly value: string
}

/** The database's default for projects.color. */
export const DEFAULT_COLOR = '#6366f1'

export const PALETTE: readonly PaletteColor[] = [
  { name: 'Red', value: '#dc2626' },
  { name: 'Orange', value: '#ea580c' },
  { name: 'Amber', value: '#b45309' },
  { name: 'Olive', value: '#4d7c0f' },
  { name: 'Green', value: '#15803d' },
  { name: 'Teal', value: '#0d9488' },
  { name: 'Sky', value: '#0284c7' },
  { name: 'Blue', value: '#3b82f6' },
  { name: 'Indigo', value: DEFAULT_COLOR },
  { name: 'Purple', value: '#8b5cf6' },
  { name: 'Pink', value: '#db2777' },
  { name: 'Gray', value: '#737373' },
]
