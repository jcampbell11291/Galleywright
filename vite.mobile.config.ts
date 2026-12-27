// Builds the page of the Android app (src/mobile) into the Android project's
// assets; Gradle then packs it. See android/README.md.
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  root: resolve(__dirname, 'src/mobile'),
  base: './',
  build: {
    outDir: resolve(__dirname, 'android/app/src/main/assets/www'),
    emptyOutDir: true,
    target: 'chrome111',
    // The fonts stay files of their own: the page's rules don't allow data: fonts.
    assetsInlineLimit: 0
  }
})
