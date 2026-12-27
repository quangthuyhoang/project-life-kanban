/// <reference types="vitest/config" />
// Vite + Vitest config. `base` matches the GitHub Pages sub-path.
import { fileURLToPath, URL } from 'node:url'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

import { BACKGROUND_COLOR, THEME_COLOR } from './pwa-theme.ts'

const BASE = '/project-life-kanban/'

export default defineConfig({
  base: BASE,
  plugins: [
    vue(),
    {
      name: 'inject-theme-color',
      transformIndexHtml: () => [
        { tag: 'meta', attrs: { name: 'theme-color', content: THEME_COLOR }, injectTo: 'head' },
      ],
    },
    tailwindcss(),
    VitePWA({
      // The user decides when to reload into a new version (see UpdatePrompt.vue).
      registerType: 'prompt',
      includeAssets: ['favicon.ico', 'apple-touch-icon-180x180.png', 'logo.svg'],
      manifest: {
        name: 'Life Kanban',
        short_name: 'Kanban',
        start_url: BASE,
        scope: BASE,
        display: 'standalone',
        theme_color: THEME_COLOR,
        background_color: BACKGROUND_COLOR,
        icons: [
          { src: 'pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      // App shell only. No runtimeCaching on purpose: Supabase and API responses are
      // authenticated and must never be stored in the service worker cache.
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: { port: 5173 },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/testSetup.ts'],
    // Dummy public values so the suite never depends on a developer's gitignored .env.local.
    env: {
      // Unlike the zones the specs mock, so a test can't pass by falling back to the machine's.
      TZ: 'UTC',
      VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
      VITE_API_BASE_URL: 'http://127.0.0.1:8000',
    },
  },
})
