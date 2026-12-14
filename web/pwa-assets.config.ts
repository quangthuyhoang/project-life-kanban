// Icon generation config: `npm run generate-pwa-assets` writes the PNG/ICO icons into public/.
import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config'

// Same blue as --color-accent in styles.css, so the padded maskable and iOS icons have no white frame.
const ICON_BACKGROUND = '#1d4ed8'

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
