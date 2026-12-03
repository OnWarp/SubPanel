import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

import { cloudflare } from "@cloudflare/vite-plugin";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), cloudflare()],
  build: {
    // Vite inlines imported assets under 4 kB. The JetBrains Mono cyrillic-ext
    // subset is 2 kB, so it became a data: font. public/_headers CSP is
    // default-src 'self', which does not allow data: fonts.
    assetsInlineLimit(filePath) {
      if (filePath.endsWith('.woff2') || filePath.endsWith('.woff')) return false
    },
  },
})