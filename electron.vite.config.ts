import { resolve } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { defineConfig } from 'electron-vite'
import { buildThesaurus, OUT as THESAURUS } from './scripts/thesaurus.mjs'

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8'))

export default defineConfig({
  main: {
    build: { outDir: 'out/main' }
  },
  preload: {
    build: {
      outDir: 'out/preload',
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } }
    }
  },
  renderer: {
    root: 'src/renderer',
    define: { __APP_VERSION__: JSON.stringify(pkg.version) },
    worker: { format: 'es' },
    plugins: [
      {
        // The thesaurus file is made from WordNet when it isn't there yet (npm run thesaurus makes it again).
        name: 'galley-thesaurus',
        config: () => void (existsSync(THESAURUS) || buildThesaurus())
      },
      {
        // Only the development server needs the page to reach localhost.
        name: 'galley-csp',
        apply: 'build',
        transformIndexHtml: (html) => html.replace(' ws://localhost:*', '')
      },
      {
        // Fontsource offers each font twice, as .woff2 and as .woff for old browsers. Electron only ever loads the first.
        name: 'galley-woff2-only',
        enforce: 'pre',
        transform: (code, id) => (/@fontsource[\\/].*\.css/.test(id) ? { code: code.replace(/,\s*url\([^)]*\.woff\)\s*format\((['"])woff\1\)/g, ''), map: null } : null)
      }
    ],
    build: {
      outDir: 'out/renderer',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          print: resolve(__dirname, 'src/renderer/print.html')
        }
      }
    }
  }
})
