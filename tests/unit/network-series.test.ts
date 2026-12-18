// A series link that points at a network share is followed only on a share the
// writer chose on this computer, so a book or backup from someone else can't make
// Windows connect (and sign in) to their server.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertSeriesAllowed, isSeriesFolder, networkShare, readSeries, trustFolder, useTrustFile, writeSeries } from '../../src/main/store'
import { newSeries } from '../../src/core/model'

describe('network series folders', () => {
  it('finds the server and share of a network path', () => {
    expect(networkShare('\\\\Evil\\Share\\Hawk.series')).toBe('\\\\evil\\share')
    expect(networkShare('//evil/share/Hawk.series')).toBe('\\\\evil\\share')
    expect(networkShare('\\\\?\\UNC\\evil\\share\\x')).toBe('\\\\evil\\share')
    expect(networkShare('\\\\evil@SSL\\DavWWWRoot\\x')).toBe('\\\\evil@ssl\\davwwwroot')
    expect(networkShare('C:\\Users\\me\\Hawk.series')).toBeNull()
    expect(networkShare('\\\\?\\C:\\Users\\me\\Hawk.series')).toBeNull()
    expect(networkShare('/home/me/Hawk.series')).toBeNull()
  })

  it('refuses a share nobody chose, without touching it, and allows it once chosen', async () => {
    const data = mkdtempSync(path.join(tmpdir(), 'gw-trust-'))
    const file = path.join(data, 'trusted-network-folders.json')
    useTrustFile(file)
    const far = '\\\\evil\\share\\Hawk.series'
    expect(() => assertSeriesAllowed(far)).toThrow(/network folder/)
    await expect(readSeries(far)).rejects.toThrow(/haven’t chosen/)
    await expect(writeSeries(far, newSeries('Hawk'))).rejects.toThrow(/haven’t chosen/)
    expect(await isSeriesFolder(far)).toBe(false)
    // Local folders are never affected.
    expect(() => assertSeriesAllowed(path.join(data, 'Hawk.series'))).not.toThrow()

    await trustFolder('\\\\NAS\\Books\\Hawk.series')
    expect(() => assertSeriesAllowed('\\\\nas\\books\\Other\\Hawk.series')).not.toThrow()
    expect(() => assertSeriesAllowed(far)).toThrow()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(['\\\\nas\\books'])
  })
})
