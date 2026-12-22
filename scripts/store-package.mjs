// Builds the Microsoft Store package, dist/Galleywright-<version>-store.msix
// ("-store-test" when it can't go into the Store)
// (Windows only: it needs makeappx). Run after npm run build.
//
//   node scripts/store-package.mjs          for the Store: needs the real identity
//   node scripts/store-package.mjs --test   to try on this computer: placeholders are fine
//
// The identity is in build/store.json. Copy the three values from Partner Center:
// the app's page > Product management > Product identity. They aren't secret.
// The package isn't signed: Microsoft signs it when it goes into the Store.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (f) => readFileSync(path.join(root, f), 'utf8')
const id = JSON.parse(read('build/store.json'))
const { version } = JSON.parse(read('package.json'))
const forTest = process.argv.includes('--test')

const problems = []
if (/PLACEHOLDER/.test(id.identityName) || /^CN=[0-]+$/.test(id.publisher)) problems.push('build/store.json still has placeholders; copy the values from Partner Center.')
// Store rule: a package version can't start with 0.
if (/^0\./.test(version)) problems.push(`The Store doesn't take version ${version}: the first number can't be 0. Release 1.0.0 or later.`)
if (problems.length && !forTest) {
  console.error('Not built:\n- ' + problems.join('\n- '))
  process.exit(1)
}
for (const p of problems) console.log('For testing only. ' + p)

// The installer's settings, without the AI features' files: the Store version has none.
const base = load(read('electron-builder.yml'))
base.files.push('!out/mcp/**')
base.extraResources = base.extraResources.filter((r) => !/mcp/.test(r.from))

const { build, Platform, Arch } = await import('electron-builder')
await build({
  projectDir: root,
  targets: Platform.WINDOWS.createTarget('appx', Arch.x64),
  publish: 'never',
  config: {
    ...base,
    ...(version.startsWith('0.') ? { extraMetadata: { version: '1.0.0' } } : {}),
    appx: {
      ...id,
      applicationId: 'Galleywright',
      displayName: 'Galleywright',
      backgroundColor: 'transparent',
      languages: ['en-US'],
      minVersion: '10.0.17763.0',
      maxVersionTested: '10.0.26100.0',
      artifactName: 'Galleywright-${version}-store' + (problems.length ? '-test' : '') + '.msix'
    }
  }
})
