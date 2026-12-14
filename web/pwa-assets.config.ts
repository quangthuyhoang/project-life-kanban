// Icon generation config: `npm run generate-pwa-assets` writes the PNG/ICO icons into public/.
import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config'
import { THEME_COLOR } from './pwa-theme.ts'

// The brand blue fills the padded maskable and iOS icons so they have no white frame.
const ICON_BACKGROUND = THEME_COLOR

export default defineConfig({
  preset: {
    ...minimal2023Preset,
    maskable: {
      ...minimal2023Preset.maskable,
      resizeOptions: { background: ICON_BACKGROUND, fit: 'contain' },
    },
    apple: {
      ...minimal2023Preset.apple,
      resizeOptions: { background: ICON_BACKGROUND, fit: 'contain' },
    },
  },
  images: ['public/logo.svg'],
})
