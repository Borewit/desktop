import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'

const require = createRequire(import.meta.url)
const { LinkStore } = require('../electron/link/store')
const { trackKey } = require('../electron/link/protocol')
const { createMobileCatalog } = require('../electron/link/mobileCatalog')
const { candidateOriginalSizes, resolvePhoneFiles } = require('../server/phoneFileMatch')

function makeDb() {
  const db = new DatabaseSync(':memory:')
  db.transaction = fn => (...args) => {
    db.exec('BEGIN')
    try {
      const result = fn(...args)
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  db.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE playlists (id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT, user_id TEXT, name TEXT);
    CREATE TABLE tracks (
      id TEXT PRIMARY KEY,
      file_path TEXT UNIQUE NOT NULL,
      file_hash TEXT,
      title TEXT,
      artist TEXT,
      album TEXT,
      album_artist TEXT,
      track_num INTEGER,
      disc_num INTEGER,
      year INTEGER,
      genre TEXT,
      duration REAL,
      artwork_path TEXT,
      artwork_url TEXT,
      source_ref TEXT,
      download_source TEXT
    );
  `)
  return db
}

test('createTrackMatcher preserves matchTrack semantics and scales in O(D + P)', () => {
  const db = makeDb()
  const store = new LinkStore(db)
  const insert = db.prepare(`
    INSERT INTO tracks (id, file_path, file_hash, title, artist, album, album_artist, duration)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  insert.run('t1', '/music/song1.flac', 'hash1', 'Midnight City', 'M83', 'Hurry Up', 'M83', 243)
  insert.run('t1_ghost', 'ghost://link/g1', 'hash_g1', 'Midnight City', 'M83', 'Hurry Up', 'M83', 243)
  insert.run('t2', '/music/collab.flac', 'hash2', '30 For 30', 'SZA, Kendrick Lamar', 'SOS', 'SZA', 278)
  insert.run('t3', '/music/alias.flac', 'hash3', 'Original Name', 'Artist A', 'Album A', 'Artist A', 200)
  db.prepare('INSERT INTO link_track_aliases (track_key, track_id) VALUES (?, ?)').run('artist a|renamed track|200', 't3')

  // Populate 2000 extra desktop tracks to verify linear scaling.
  db.exec('BEGIN')
  for (let i = 0; i < 2000; i++) {
    insert.run(`bulk_${i}`, `/music/bulk_${i}.flac`, `bulk_hash_${i}`, `Track ${i}`, `Artist ${i % 100}`, `Album ${i % 50}`, `Artist ${i % 100}`, 180 + (i % 60))
  }
  db.exec('COMMIT')

  const matcher = store.createTrackMatcher()

  // Exact match prefers real file over ghost
  const exactQuery = { track_key: trackKey({ artist: 'M83', title: 'Midnight City', duration: 243 }) }
  assert.equal(matcher.matchTrack(exactQuery)?.id, 't1')
  assert.equal(store.matchTrack(exactQuery)?.id, 't1')

  // Reordered collaborator credits match via album_artist
  const collabQuery = {
    track_key: trackKey({ artist: 'Kendrick Lamar, SZA', title: '30 For 30', duration: 278 }),
    artist: 'Kendrick Lamar, SZA',
    album: 'SOS',
    album_artist: 'SZA',
  }
  assert.equal(matcher.matchTrack(collabQuery)?.id, 't2')
  assert.equal(store.matchTrack(collabQuery)?.id, 't2')

  // Alias match
  const aliasQuery = { track_key: 'artist a|renamed track|200' }
  assert.equal(matcher.matchTrack(aliasQuery)?.id, 't3')
  assert.equal(store.matchTrack(aliasQuery)?.id, 't3')

  // Hash match
  assert.equal(matcher.matchTrack({ file_hash: 'hash2', track_key: 'x|y|1' })?.id, 't2')

  // Benchmark 1000 lookups against 2004 desktop tracks
  const start = performance.now()
  let hits = 0
  for (let i = 0; i < 1000; i++) {
    const res = matcher.matchTrack({
      track_key: trackKey({ artist: `Artist ${i % 100}`, title: `Track ${i}`, duration: 180 + (i % 60) }),
    })
    if (res) hits++
  }
  const elapsedMs = performance.now() - start
  assert.equal(hits, 1000)
  assert.ok(elapsedMs < 500, `Expected 1000 indexed lookups to finish quickly, took ${elapsedMs.toFixed(1)}ms`)
})

test('mobileCatalog accept uses indexed desktop matching without duplicating existing files', () => {
  const db = makeDb()
  const store = new LinkStore(db)
  db.prepare(`
    INSERT INTO tracks (id, file_path, file_hash, title, artist, album, album_artist, duration)
    VALUES ('real1', '/music/real1.flac', 'h1', '30 For 30 (with Kendrick Lamar)', 'SZA', 'SOS', 'SZA', 278)
  `).run()
  const catalog = createMobileCatalog(db, store)
  const result = catalog.accept({
    userId: 'u1',
    deviceId: 'phone1',
    body: {
      snapshot_id: 'snap_12345678',
      page: 0,
      pages: 1,
      complete: true,
      items: [
        { title: '30 For 30', artist: 'Kendrick Lamar', album: 'SOS', duration: 278 },
        { title: 'Phone Only Song', artist: 'Indie Artist', album: 'Demo', duration: 210 },
      ],
    },
  })
  assert.equal(result.accepted, 2)
  const linked = db.prepare('SELECT track_id FROM link_mobile_catalog ORDER BY track_key').all().map(r => r.track_id)
  assert.ok(linked.includes('real1'), 'Should link split-credit phone track to existing real desktop track')
  const ghosts = db.prepare("SELECT title FROM tracks WHERE file_path LIKE 'ghost://mobile/%'").all()
  assert.deepEqual(ghosts.map(g => g.title), ['Phone Only Song'])
})

test('phoneFileMatch candidateOriginalSizes and resolvePhoneFiles work concurrently', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lokal-match-'))
  try {
    const db = makeDb()
    const files = []
    for (let i = 0; i < 20; i++) {
      const p = path.join(dir, `f${i}.bin`)
      const buf = Buffer.from(`audio-payload-${i}-`.repeat(10 + i))
      fs.writeFileSync(p, buf)
      db.prepare('INSERT INTO tracks (id, file_path, title, artist, duration) VALUES (?, ?, ?, ?, ?)').run(`id_${i}`, p, `T${i}`, `A${i}`, 120)
      files.push({ id: `id_${i}`, path: p, size: buf.length, buf })
    }
    const target = files[7]
    const sizes = await candidateOriginalSizes(db, [target.size, 999999])
    assert.deepEqual(sizes, [target.size])

    const { createHash } = require('crypto')
    const sha256 = createHash('sha256').update(target.buf).digest('hex')
    const matches = await resolvePhoneFiles(db, [{ size: target.size, sha256 }])
    assert.deepEqual(matches, [{ index: 0, trackId: target.id }])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
