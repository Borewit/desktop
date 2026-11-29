const assert = require('node:assert/strict')
const { test } = require('node:test')

const rows = [
  { id: 'one', title: 'One', artist: 'Artist', file_path: 'C:\\music\\one.flac', file_hash: 'abc' },
  { id: 'ghost', title: 'Ghost', artist: 'Artist', file_path: 'ghost://youtube/online/123' },
]
let query = ''
let parameters = []
let queryCount = 0
const database = {
  prepare(sql) {
    query = sql
    return {
      all(...ids) {
        parameters = ids
        queryCount++
        return rows.filter(row => ids.includes(row.id) && !row.file_path.startsWith('ghost://'))
      },
    }
  },
}

let activeDatabase = database
const db = require('../electron/ipc/db')
const originalGetDB = db.getDB
db.getDB = () => activeDatabase
const router = require('../server/routes/remote')
db.getDB = originalGetDB
const lookup = router.stack.find(layer => layer.route?.path === '/library/tracks/lookup')
  .route.stack[0].handle

function response() {
  return {
    statusCode: 200,
    headers: {},
    status(code) { this.statusCode = code; return this },
    set(name, value) { this.headers[name] = value; return this },
    json(body) { this.body = body; return this },
  }
}

function request(body, linkDevice = { id: 'phone', user_id: 'guest' }) {
  const res = response()
  lookup({ body, linkDevice }, res)
  return res
}

test('paired exact-ID lookup returns matching compact metadata and omits unknown or ghost tracks', () => {
  const res = request({ ids: ['one', 'missing', 'ghost'] })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(parameters, ['one', 'missing', 'ghost'])
  assert.match(query, /t\.id IN \(\?,\?,\?\)/)
  assert.doesNotMatch(query, /one|missing/)
  assert.match(query, /t\.file_path NOT LIKE 'ghost:\/\/%'/)
  assert.deepEqual(res.body.items.map(item => item.id), ['one'])
  assert.equal(res.body.items[0].fileType, 'flac')
  assert.equal(res.body.items[0].title, 'One')
  assert.equal(res.body.items[0].artist, 'Artist')
  assert.equal('file_path' in res.body.items[0], false)
  assert.equal(res.headers['Cache-Control'], 'private, no-store')
})

test('exact-ID lookup rejects malformed, duplicate, and oversized ID lists', () => {
  const before = queryCount
  for (const ids of [null, [], Array(101).fill('id'), ['one', 'one'], [''], ['  '], [1]]) {
    const res = request({ ids })
    assert.equal(res.statusCode, 400)
    assert.equal(typeof res.body.error, 'string')
  }
  assert.equal(queryCount, before)
})

test('exact-ID lookup rejects unpaired phones before querying', () => {
  const before = queryCount
  const res = request({ ids: ['one'] }, null)
  assert.equal(res.statusCode, 403)
  assert.match(res.body.error, /Pair this phone/)
  assert.equal(queryCount, before)
})

const matchHandler = router.stack.find(layer => layer.route?.path === '/library/tracks/match')
  .route.stack[0].handle

test('batch track match resolves ordered playlist recordings and rejects ghosts and ambiguous takes', () => {
  const hash = 'a'.repeat(64)
  const libraryRows = [
    { id: 'pc-1', title: 'First Song', artist: 'Artist A', album: 'Album One', album_artist: 'Artist A', duration: 200, file_path: '/music/1.flac', file_hash: hash, download_source: null },
    { id: 'pc-2', title: 'Second Song (Remastered 2020)', artist: 'Beyoncé', album: 'Album Two', album_artist: 'Beyoncé', duration: 181, file_path: '/music/2.flac', file_hash: null, download_source: null },
    { id: 'pc-2-mobile', title: 'Second Song', artist: 'Beyonce', album: 'Album Two', album_artist: 'Beyonce', duration: 180, file_path: '/music/mobile/2.flac', file_hash: null, download_source: 'mobile' },
    { id: 'pc-ambig-1', title: 'Duplicate', artist: 'Artist C', album: 'Album C', album_artist: 'Artist C', duration: 150, file_path: '/music/c1.flac', file_hash: null, download_source: null },
    { id: 'pc-ambig-2', title: 'Duplicate', artist: 'Artist C', album: 'Album C', album_artist: 'Artist C', duration: 151, file_path: '/music/c2.flac', file_hash: null, download_source: null },
    { id: 'pc-ghost', title: 'Ghost Only', artist: 'Artist D', album: 'Album D', album_artist: 'Artist D', duration: 190, file_path: 'ghost://link/abc', file_hash: null, download_source: null },
  ]
  const prevDatabase = activeDatabase
  activeDatabase = {
    prepare(sql) {
      assert.match(sql, /file_path NOT LIKE 'ghost:\/\/%'/)
      return {
        all: () => libraryRows.filter(row => !row.file_path.startsWith('ghost://')),
      }
    },
  }
  try {
    const res = response()
    matchHandler({
      linkDevice: { id: 'phone', user_id: 'guest' },
      body: {
        tracks: [
          { title: 'Renamed Local', artist: 'Wrong', duration: 200, file_hash: hash },
          { title: 'Second Song', artist: 'Beyonce', album: 'Album Two', duration: 180 },
          { title: 'Duplicate', artist: 'Artist C', album: 'Album C', duration: 150 },
          { title: 'Ghost Only', artist: 'Artist D', album: 'Album D', duration: 190 },
          { title: 'Not On PC', artist: 'Artist Z', album: 'Album Z', duration: 210 },
        ],
      },
    }, res)
    assert.equal(res.statusCode, 200)
    assert.equal(res.headers['Cache-Control'], 'private, no-store')
    assert.deepEqual(res.body.trackIds, ['pc-1', 'pc-2', null, null, null])
  } finally {
    activeDatabase = prevDatabase
  }
})

test('batch track match validates payload bounds and pairing', () => {
  const unpaired = response()
  matchHandler({ body: { tracks: [{ title: 'A', artist: 'B', duration: 10 }] }, linkDevice: null }, unpaired)
  assert.equal(unpaired.statusCode, 403)

  for (const tracks of [null, [], Array(501).fill({ title: 'A' }), ['bad']]) {
    const res = response()
    matchHandler({ body: { tracks }, linkDevice: { id: 'phone', user_id: 'guest' } }, res)
    assert.equal(res.statusCode, 400)
  }
})
