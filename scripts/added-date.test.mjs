// When a song joined the library lives in its file, in the LOKAL_ADDED tag
// (electron/addedDate.js); tracks.added_at is the library's copy of it.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { toTag, parse, fromMeta, readAddedDate, writeAddedDate, stampNewFile, stampAddedDates } = require('../electron/addedDate.js')
const { DatabaseSync } = require('node:sqlite')
const mm = require('../electron/musicMetadata.js')

// A tiny MP3: frames of MPEG-1 Layer III, 128 kbps, 44.1 kHz (417 bytes each).
function mp3(filePath) {
  const frame = Buffer.alloc(417)
  frame.set([0xff, 0xfb, 0x90, 0x64])
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, Buffer.concat(Array.from({ length: 20 }, () => frame)))
}

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lokal-added-date-'))
const quiet = { log: { warn() {} } }

async function tagTypesOf(filePath) {
  return (await mm.parseFile(filePath, { duration: false })).format.tagTypes
}

test('automatic date stamping preserves original downloaded AC-4 bytes', async t => {
  const dir = tempDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'song.ac4.m4a')
  mp3(file) // A taggable fixture proves the exclusion prevents rewriting.
  const original = fs.readFileSync(file)
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE tracks (file_path TEXT, added_at INTEGER, codec TEXT)')
  db.prepare('INSERT INTO tracks VALUES (?, ?, ?)').run(file, 1760875200, 'AC-4')
  assert.equal(await stampNewFile(db, file), false)
  assert.deepEqual(await stampAddedDates(db, [file]), { written: 0, failed: 0 })
  assert.deepEqual(fs.readFileSync(file), original)
  assert.equal(db.prepare('SELECT added_at FROM tracks').get().added_at, 1760875200)
})

test('the tag holds the moment in UTC, and reads back', () => {
  assert.equal(toTag(1760875200), '2025-10-19T12:00:00Z')
  assert.equal(parse('2025-10-19T12:00:00Z'), 1760875200)
  assert.equal(parse('1760875200'), 1760875200, 'seconds')
  assert.equal(parse('1760875200000'), 1760875200, 'milliseconds')
  assert.equal(parse(''), null)
  assert.equal(parse('yesterday'), null)
  assert.equal(parse('1970-01-02T00:00:00Z'), null, 'too old to be a real date')
  assert.equal(parse(toTag(Date.now() / 1000 + 10 * 86400)), null, 'not in the future')
  assert.equal(fromMeta({ native: { vorbis: [{ id: 'LOKAL_ADDED', value: '2025-10-19T12:00:00Z' }] } }), 1760875200)
  assert.equal(fromMeta({ native: { 'ID3v2.4': [{ id: 'TXXX:LOKAL_ADDED', value: { description: 'LOKAL_ADDED', text: '2025-10-19T12:00:00Z' } }] } }), 1760875200)
  assert.equal(fromMeta({ native: { 'ID3v2.4': [{ id: 'TXXX:OTHER', value: '2025-10-19T12:00:00Z' }] } }), null)
})

test('an MP3 gets the tag without an ID3v1 tag', async () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'song.mp3')
    mp3(file)
    assert.equal(await readAddedDate(file), null)
    await writeAddedDate(file, 1760875200)
    assert.equal(await readAddedDate(file), 1760875200)
    assert.ok(!(await tagTypesOf(file)).includes('ID3v1'), 'no ID3v1 tag added')
    // Written again: replaced, not a second frame.
    await writeAddedDate(file, 1760961600)
    assert.equal(await readAddedDate(file), 1760961600)
    const tagged = await mm.parseFile(file, { duration: false })
    const frames = (tagged.native['ID3v2.4'] || []).filter(frame => frame.id === 'TXXX:LOKAL_ADDED')
    assert.equal(frames.length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("files without the tag get the library's date; the scan doesn't see them as changed", async () => {
  const dir = tempDir()
  try {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE tracks (id TEXT, file_path TEXT, added_at INTEGER, last_modified REAL)')
    const old = path.join(dir, 'old.mp3')
    const msRow = path.join(dir, 'ms.mp3')
    const gone = path.join(dir, 'gone.mp3')
    mp3(old)
    mp3(msRow)
    db.prepare('INSERT INTO tracks VALUES (?, ?, ?, ?)').run('a', old, 1600000000, 0)
    db.prepare('INSERT INTO tracks VALUES (?, ?, ?, ?)').run('b', msRow, 1600000000123, 0)
    db.prepare('INSERT INTO tracks VALUES (?, ?, ?, ?)').run('c', gone, 1600000000, 0)
    db.prepare('INSERT INTO tracks VALUES (?, ?, ?, ?)').run('d', 'ghost://x', 1600000000, 0)

    const result = await stampAddedDates(db, [old, msRow, gone, 'ghost://x', path.join(dir, 'not-in-library.mp3')], quiet)
    assert.deepEqual(result, { written: 2, failed: 0 })
    assert.equal(await readAddedDate(old), 1600000000)
    assert.equal(await readAddedDate(msRow), 1600000000, 'milliseconds in an old row are read as such')
    const row = db.prepare('SELECT last_modified FROM tracks WHERE id = ?').get('a')
    assert.equal(row.last_modified, fs.statSync(old).mtimeMs)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a new song gets now, whatever date its file came with", async () => {
  const dir = tempDir()
  try {
    const file = path.join(dir, 'download.mp3')
    mp3(file)
    await writeAddedDate(file, 1500000000)
    const before = Math.floor(Date.now() / 1000)
    assert.equal(await stampNewFile(null, file, undefined, quiet), true)
    const added = await readAddedDate(file)
    assert.ok(added >= before && added <= Math.floor(Date.now() / 1000) + 1)
    assert.equal(await stampNewFile(null, path.join(dir, 'missing.mp3'), undefined, quiet), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
