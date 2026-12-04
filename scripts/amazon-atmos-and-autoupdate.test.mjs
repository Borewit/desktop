import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')
const AdmZip = require('adm-zip')
const { selectAddonAtmosTiers } = require('../electron/audio/atmos')
const { PackageService } = require('../electron/mornye/packages')

function makePackage(manifest, code) {
  const zip = new AdmZip()
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)))
  zip.addFile('index.js', Buffer.from(code))
  return zip.toBuffer()
}

test('selectAddonAtmosTiers routes Amazon AC-4 and E-AC-3 JOC by platform and output mode', () => {
  const amazon = {
    name: 'amazon',
    manifest: {
      qualityOptions: [
        { id: 'best', kind: 'lossless' },
        { id: 'eac3', kind: 'spatial' },
        { id: 'ac4', kind: 'spatial' },
      ],
    },
  }
  const tidal = {
    name: 'tidal-web',
    manifest: {
      qualityOptions: [
        { id: 'HI_RES_LOSSLESS', kind: 'lossless' },
        { id: 'DOLBY_ATMOS', kind: 'spatial' },
      ],
    },
  }

  // Windows headphones: AC-4 first, E-AC-3 JOC fallback.
  assert.deepEqual(selectAddonAtmosTiers(amazon, { selected: 'best', mode: 'headphones', platform: 'win32' }), ['ac4', 'eac3'])
  // Explicit E-AC-3 preference on Windows headphones honors E-AC-3 first.
  assert.deepEqual(selectAddonAtmosTiers(amazon, { selected: 'eac3', mode: 'headphones', platform: 'win32' }), ['eac3', 'ac4'])
  // HDMI passthrough and macOS/Linux use Amazon's E-AC-3 JOC tier (never AC-4).
  assert.deepEqual(selectAddonAtmosTiers(amazon, { selected: 'ac4', mode: 'hdmi', platform: 'win32' }), ['eac3'])
  assert.deepEqual(selectAddonAtmosTiers(amazon, { selected: 'ac4', mode: 'headphones', platform: 'darwin' }), ['eac3'])
  assert.deepEqual(selectAddonAtmosTiers(amazon, { selected: 'best', mode: 'hdmi', platform: 'linux' }), ['eac3'])
  // Tidal keeps DOLBY_ATMOS.
  assert.deepEqual(selectAddonAtmosTiers(tidal, { selected: 'HI_RES_LOSSLESS', mode: 'hdmi', platform: 'win32' }), ['DOLBY_ATMOS'])
})

test('PackageService.autoUpdateInstalled updates installed addons from their origin repo only', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lokal-mornye-autoupdate-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const db = new Database(':memory:')
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)')
  t.after(() => db.close())

  const baseManifest = {
    name: 'amazon',
    displayName: 'Amazon Music',
    type: ['download_provider'],
    permissions: { network: [], storage: false, file: false },
    qualityOptions: [{ id: 'best', kind: 'lossless' }, { id: 'eac3', kind: 'spatial' }, { id: 'ac4', kind: 'spatial' }],
  }
  const code = 'registerExtension({ searchTracks() { return [] }, download() { return { success: false } } })'
  const v1Buf = makePackage({ ...baseManifest, version: '2.3.20' }, code)
  const v2Buf = makePackage({ ...baseManifest, version: '2.3.21' }, code)
  const v2Sha = crypto.createHash('sha256').update(v2Buf).digest('hex')

  const service = new PackageService(db, { root })
  const repoId = service.repos()[0].id
  // Seed repository with v1 first and install from it.
  const v1Sha = crypto.createHash('sha256').update(v1Buf).digest('hex')
  db.prepare('UPDATE mornye_repositories SET index_json=?, refreshed_at=? WHERE id=?').run(
    JSON.stringify([{ id: 'amazon', version: '2.3.20', sha256: v1Sha, download_url: 'https://example.com/amzn-v1.sflx', category: 'download', min_app_version: '1.0.0' }]),
    Date.now(),
    repoId,
  )
  service.document = async url => (url.includes('v2') ? v2Buf : v1Buf)

  await service.install({ repositoryId: repoId, id: 'amazon' })
  assert.equal(service.list()[0].version, '2.3.20')

  // Publish v2 in the same origin repository -> autoUpdateInstalled upgrades it.
  db.prepare('UPDATE mornye_repositories SET index_json=?, refreshed_at=? WHERE id=?').run(
    JSON.stringify([{ id: 'amazon', version: '2.3.21', sha256: v2Sha, download_url: 'https://example.com/amzn-v2.sflx', category: 'download', min_app_version: '1.0.0' }]),
    Date.now(),
    repoId,
  )

  const updated = await service.autoUpdateInstalled()
  assert.deepEqual(updated, [{ id: 'amazon', from: '2.3.20', to: '2.3.21' }])
  assert.equal(service.list()[0].version, '2.3.21')
})
