// Builds the page of the Android app (src/mobile) into the Android project's
// assets; Gradle then packs it. See android/README.md.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  root: resolve(__dirname, 'src/mobile'),
  base: './',
  plugins: [
    {
      // The licences travel with the app, as they do with the desktop one.
      name: 'licences',
      generateBundle() {
        for (const fileName of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) this.emitFile({ type: 'asset', fileName, source: readFileSync(resolve(__dirname, fileName)) })
      }
    }
  ],
  build: {
    outDir: resolve(__dirname, 'android/app/src/main/assets/www'),
    emptyOutDir: true,
    target: 'chrome111',
    // The fonts stay files of their own: the page's rules don't allow data: fonts.
    assetsInlineLimit: 0
  }
})
