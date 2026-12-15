// Builds the MCP server for Claude Desktop into one file with no
// node_modules, which scripts/pack-mcpb.mjs then packs as galleywright.mcpb.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8'))

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: resolve(__dirname, 'src/mcp/server.ts'),
    outDir: 'out/mcp/server',
    emptyOutDir: true,
    target: 'node18',
    minify: false,
    rollupOptions: { output: { format: 'esm', entryFileNames: 'index.mjs', inlineDynamicImports: true } }
  }
})
