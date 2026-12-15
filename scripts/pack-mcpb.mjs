// Packs out/mcp/server/index.mjs and a manifest into out/mcp/galleywright.mcpb,
// a Claude Desktop extension (MCP Bundle). Opening the file in Claude Desktop
// installs it. Spec: https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

const manifest = {
  manifest_version: '0.3',
  name: 'galleywright',
  display_name: 'Galleywright',
  version: pkg.version,
  description: 'Lets Claude read and edit your Galleywright book: scenes, glossary, case files and margin comments.',
  long_description:
    'Claude can read your manuscript, search it, add margin comments, edit or add scenes, and keep your glossary and case files up to date. Everything stays on your computer: the extension reads and writes the book folder directly, and every scene Claude changes gets a snapshot of the earlier text first, which you can compare and restore in Galleywright. It uses your Claude plan; no API key is needed. By default it works on the book you last opened in Galleywright.',
  author: { name: pkg.author || 'Galleywright' },
  repository: { type: 'git', url: 'https://github.com/jcampbell11291/Galleywright.git' },
  homepage: 'https://github.com/jcampbell11291/Galleywright',
  license: pkg.license,
  icon: 'icon.png',
  server: {
    type: 'node',
    entry_point: 'server/index.mjs',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/server/index.mjs'],
      env: { GALLEY_BOOK: '${user_config.book_folder}' }
    }
  },
  user_config: {
    book_folder: {
      type: 'directory',
      title: 'Book folder (optional)',
      description: 'A .galley book folder, or a folder of books. Leave empty to use the books you have opened in Galleywright.',
      required: false
    }
  },
  tools_generated: true,
  keywords: ['writing', 'books', 'manuscript', 'fiction'],
  compatibility: { platforms: ['win32', 'darwin', 'linux'], runtimes: { node: '>=18.0.0' } }
}

const z = new JSZip()
z.file('manifest.json', JSON.stringify(manifest, null, 2))
z.file('server/index.mjs', readFileSync(resolve(root, 'out/mcp/server/index.mjs')))
z.file('icon.png', readFileSync(resolve(root, 'build/icon.png')))
z.file('LICENSE', readFileSync(resolve(root, 'LICENSE')))
z.file('THIRD-PARTY-NOTICES.md', readFileSync(resolve(root, 'THIRD-PARTY-NOTICES.md')))
const out = resolve(root, 'out/mcp/galleywright.mcpb')
writeFileSync(out, await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
console.log('Packed', out)
