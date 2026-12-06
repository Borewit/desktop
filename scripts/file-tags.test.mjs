// Edit Track writes what it saves into the song's file (electron/fileComment.js
// writeFileTags, called by track:update and the web server's PUT /tracks/:id),
// so a rescan -- which reads the file with electron/musicMetadata.js, as here --
// gets the edited title, artist and the rest back, not the old ones.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { fileTagEdits, writeFileTags } = require('../electron/fileComment.js')
const mm = require('../electron/musicMetadata.js')

// About a second of silent MPEG-1 Layer III (128 kb/s, 44.1 kHz, stereo):
// every frame is a header and zeroed side info / main data, which decodes to
// silence. No tags at all, like a freshly ripped file.
function silentMp3(frames = 40) {
  const FRAME_BYTES = 417 // 144 * 128000 / 44100, no padding
  const frame = Buffer.alloc(FRAME_BYTES)
  frame.set([0xff, 0xfb, 0x90, 0x00])
  return Buffer.concat(Array.from({ length: frames }, () => frame))
}

function tempMp3(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lokal-tags-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'song.mp3')
  fs.writeFileSync(file, silentMp3())
  return file
}

// What the library scan keeps of a file (see readTrackFile in electron/ipc/scanner.js).
async function scan(file) {
  const meta = await mm.parseFile(file, { duration: true, skipCovers: true })
  const c = meta.common
  return {
    title: c.title ?? null,
    artist: c.artist ?? null,
    album: c.album ?? null,
    album_artist: c.albumArtist ?? null,
    track_num: c.trackNumber ?? null,
    year: c.year ?? null,
    genres: c.genres ?? [],
    comment: (c.comments || []).map(entry => (typeof entry === 'string' ? entry : entry?.text)).filter(Boolean),
    label: c.labels ?? [],
    tagTypes: meta.format.tagTypes,
    duration: meta.format.duration,
  }
}

test('the generated mp3 is a playable file without tags', async (t) => {
  const tags = await scan(tempMp3(t))
  assert.ok(tags.duration > 0.9 && tags.duration < 1.2, `duration ${tags.duration}`)
  assert.equal(tags.title, null)
  assert.deepEqual(tags.tagTypes, [])
})

test('Edit Track saves the title, artist and other tags into the file', async (t) => {
  const file = tempMp3(t)
  // What TrackEditModal sends for a song whose every field was changed
  // (plus fields that only live in the library, which the file must not get).
  const saved = {
    title: 'Новое название',
    artist: 'Protostar/Laminar (feat. Veronika Redd)',
    album: 'Night Drive',
    album_artist: 'Protostar',
    track_num: 7,
    year: 2024,
    genre: 'Synthwave',
    genres: 'Synthwave, Electronic',
    record_label: 'Monstercat',
    comment: 'first line\r\nsecond line',
    explicit: 1,
    clip_url: 'https://example.com/video',
    energy: 0.8,
  }
  const edits = fileTagEdits(saved)
  assert.deepEqual(Object.keys(edits).sort(), ['album', 'album_artist', 'artist', 'comment', 'genre', 'genres', 'record_label', 'title', 'track_num', 'year'])
  await writeFileTags(file, edits)

  const tags = await scan(file)
  assert.equal(tags.title, 'Новое название')
  assert.equal(tags.artist, 'Protostar/Laminar (feat. Veronika Redd)')
  assert.equal(tags.album, 'Night Drive')
  assert.equal(tags.album_artist, 'Protostar')
  assert.equal(tags.track_num, 7)
  assert.equal(tags.year, 2024)
  assert.deepEqual(tags.genres, ['Synthwave', 'Electronic'])
  assert.deepEqual(tags.label, ['Monstercat'])
  assert.deepEqual(tags.comment, ['first line\nsecond line'])
  assert.ok(tags.tagTypes.some(type => type.startsWith('ID3v2')), `tag types ${tags.tagTypes}`)
  // No ID3v1 tag added to a file that had none.
  assert.ok(!tags.tagTypes.includes('ID3v1'))
  assert.ok(tags.duration > 0.9, 'the audio is still there')
})

test('a second edit changes only what it sends, and an emptied field is removed', async (t) => {
  const file = tempMp3(t)
  await writeFileTags(file, fileTagEdits({ title: 'Old title', artist: 'Old artist', album: 'Album', year: 1999, track_num: 3, comment: 'note' }))
  await writeFileTags(file, fileTagEdits({ title: 'New title', album: null, year: null }))

  const tags = await scan(file)
  assert.equal(tags.title, 'New title')
  assert.equal(tags.artist, 'Old artist', 'a field the edit left out stays')
  assert.equal(tags.track_num, 3)
  assert.deepEqual(tags.comment, ['note'])
  assert.equal(tags.album, null, 'an emptied album is removed')
  assert.equal(tags.year, null, 'an emptied year is removed')
})

test('nothing to write leaves the file untouched', async (t) => {
  const file = tempMp3(t)
  const before = fs.readFileSync(file)
  await writeFileTags(file, fileTagEdits({ energy: 0.5, clip_url: 'x' }))
  assert.ok(before.equals(fs.readFileSync(file)))
})

test('a missing file is an error, not a silent no-op', async () => {
  await assert.rejects(writeFileTags(path.join(os.tmpdir(), 'lokal-no-such-file.mp3'), { title: 'x' }), /File not found/)
})

// ---------------------------------------------------------------- ID3v2.3
//
// An older tag is rewritten whole (as ID3v2.4), from the fields read out of it.

function id3v23(frames) {
  const body = Buffer.concat(frames.map(([id, text]) => {
    const data = Buffer.concat([Buffer.from([0]), Buffer.from(text, 'latin1')])
    const header = Buffer.alloc(10)
    header.write(id, 0, 'latin1')
    header.writeUInt32BE(data.length, 4)
    return Buffer.concat([header, data])
  }))
  const size = body.length
  const header = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f])
  return Buffer.concat([header, body])
}

function tempId3v23Mp3(t, frames) {
  const file = tempMp3(t)
  fs.writeFileSync(file, Buffer.concat([id3v23(frames), silentMp3()]))
  return file
}

test('a cleared artist does not come back from the artist list of an ID3v2.3 file', async (t) => {
  const file = tempId3v23Mp3(t, [['TIT2', 'Song'], ['TPE1', 'Old artist'], ['TXXX', 'ARTISTS\0Old artist']])
  const before = await mm.parseFile(file)
  assert.deepEqual(before.format.tagTypes, ['ID3v2.3'])
  assert.deepEqual(before.common.artists, ['Old artist'])

  await writeFileTags(file, fileTagEdits({ artist: '' }))

  const after = await mm.parseFile(file)
  assert.equal(after.common.title, 'Song')
  assert.equal(after.common.artist, undefined)
  assert.equal(after.common.artists, undefined)
})

test('a download\'s artist override replaces a stored artist list', async (t) => {
  const { applyTags, readInfo } = require('../electron/download/tagger.js')
  const file = tempId3v23Mp3(t, [['TIT2', 'Song'], ['TPE1', 'Old artist'], ['TXXX', 'ARTISTS\0Old artist']])

  const done = await applyTags(file, { artist: 'New artist' })

  assert.equal(done.artist, 'New artist')
  assert.equal((await readInfo(file)).artist, 'New artist')
})

test('overlapping edits of one file all land, also through an ID3v2.3 upgrade', async (t) => {
  const { writeFileGenres, writeFileComment } = require('../electron/fileComment.js')
  const { writeFileLyrics } = require('../electron/lyrics/fileLyrics.js')
  const file = tempId3v23Mp3(t, [['TIT2', 'Old title'], ['TPE1', 'Artist']])

  await Promise.all([
    writeFileTags(file, fileTagEdits({ title: 'New title' })),
    writeFileGenres(file, ['Synthwave']),
    writeFileComment(file, 'note'),
    writeFileLyrics(file, 'plain words'),
  ])

  const tags = await scan(file)
  assert.equal(tags.title, 'New title')
  assert.equal(tags.artist, 'Artist')
  assert.deepEqual(tags.genres, ['Synthwave'])
  assert.deepEqual(tags.comment, ['note'])
  const { common } = await mm.parseFile(file)
  assert.equal(common.lyrics?.[0]?.text, 'plain words')
})

test('a failed edit does not block the next edit of the same file', async (t) => {
  const tagWriter = require('../electron/tagWriter.js')
  const file = tempMp3(t)
  await assert.rejects(tagWriter.update(file, () => { throw new Error('no patch') }), /no patch/)
  await writeFileTags(file, fileTagEdits({ title: 'Still writable' }))
  assert.equal((await scan(file)).title, 'Still writable')
})

test('a locked or read-only file is recognised behind the writer\'s own error', () => {
  const tagWriter = require('../electron/tagWriter.js')
  const native = Object.assign(new Error("EPERM: operation not permitted, rename 'a' -> 'b'"), { code: 'EPERM' })
  const wrapped = new Error("Failed to write 'song.mp3'", { cause: native })
  assert.equal(tagWriter.writeError(wrapped).message, 'The file is in use or read-only')
  assert.equal(tagWriter.writeError(new Error('Unsupported format')).message, 'Unsupported format')
})
