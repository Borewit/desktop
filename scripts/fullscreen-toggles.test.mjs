import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  FULLSCREEN_TRACK_DETAILS_KEY,
  FULLSCREEN_AUTO_LYRICS_KEY,
  loadFullscreenTrackDetailsVisible,
  saveFullscreenTrackDetailsVisible,
  loadFullscreenAutoShowLyrics,
  saveFullscreenAutoShowLyrics,
  shouldAutoOpenFullscreenLyrics,
} from '../src/fullscreenPrefs.js'
import { collectLocalPrefs, restoreLocalPrefs } from '../src/localPrefsBackup.js'

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    get length() { return map.size },
    key(index) { return [...map.keys()][index] ?? null },
    getItem(key) { return map.has(key) ? map.get(key) : null },
    setItem(key, value) { map.set(key, String(value)) },
    removeItem(key) { map.delete(key) },
  }
}

test('fullscreen track details visibility defaults to shown and remembers hidden across sessions', () => {
  const storage = createMemoryStorage()
  assert.equal(loadFullscreenTrackDetailsVisible(storage), true)

  saveFullscreenTrackDetailsVisible(false, storage)
  assert.equal(storage.getItem(FULLSCREEN_TRACK_DETAILS_KEY), '0')
  assert.equal(loadFullscreenTrackDetailsVisible(storage), false)

  saveFullscreenTrackDetailsVisible(true, storage)
  assert.equal(storage.getItem(FULLSCREEN_TRACK_DETAILS_KEY), '1')
  assert.equal(loadFullscreenTrackDetailsVisible(storage), true)
})

test('fullscreen auto-show lyrics defaults to enabled and remembers disabled across sessions', () => {
  const storage = createMemoryStorage()
  assert.equal(loadFullscreenAutoShowLyrics(storage), true)

  saveFullscreenAutoShowLyrics(false, storage)
  assert.equal(storage.getItem(FULLSCREEN_AUTO_LYRICS_KEY), '0')
  assert.equal(loadFullscreenAutoShowLyrics(storage), false)

  saveFullscreenAutoShowLyrics(true, storage)
  assert.equal(storage.getItem(FULLSCREEN_AUTO_LYRICS_KEY), '1')
  assert.equal(loadFullscreenAutoShowLyrics(storage), true)
})

test('fullscreen preference loaders fall back safely when storage is unavailable or invalid', () => {
  const throwing = {
    getItem() { throw new Error('blocked') },
    setItem() { throw new Error('blocked') },
  }
  assert.equal(loadFullscreenTrackDetailsVisible(null), true)
  assert.equal(loadFullscreenAutoShowLyrics(null), true)
  assert.equal(loadFullscreenTrackDetailsVisible(throwing), true)
  assert.equal(loadFullscreenAutoShowLyrics(throwing), true)
  assert.doesNotThrow(() => saveFullscreenTrackDetailsVisible(false, throwing))
  assert.doesNotThrow(() => saveFullscreenAutoShowLyrics(false, throwing))

  const garbage = createMemoryStorage({
    [FULLSCREEN_TRACK_DETAILS_KEY]: 'unexpected',
    [FULLSCREEN_AUTO_LYRICS_KEY]: '',
  })
  assert.equal(loadFullscreenTrackDetailsVisible(garbage), true)
  assert.equal(loadFullscreenAutoShowLyrics(garbage), true)
})

test('shouldAutoOpenFullscreenLyrics blocks auto-open whenever autoShowLyrics is disabled', () => {
  assert.equal(shouldAutoOpenFullscreenLyrics({
    opened: true, hasTrack: true, turntableMode: false, autoShowLyrics: true,
  }), true)
  assert.equal(shouldAutoOpenFullscreenLyrics({
    opened: true, hasTrack: true, turntableMode: false, autoShowLyrics: false,
  }), false)
  assert.equal(shouldAutoOpenFullscreenLyrics({
    opened: false, hasTrack: true, turntableMode: false, autoShowLyrics: true,
  }), false)
  assert.equal(shouldAutoOpenFullscreenLyrics({
    opened: true, hasTrack: false, turntableMode: false, autoShowLyrics: true,
  }), false)
  assert.equal(shouldAutoOpenFullscreenLyrics({
    opened: true, hasTrack: true, turntableMode: true, autoShowLyrics: true,
  }), false)
})

test('both fullscreen toggle preferences are backed up and restored by localPrefsBackup', () => {
  const prev = globalThis.localStorage
  try {
    globalThis.localStorage = createMemoryStorage()
    saveFullscreenTrackDetailsVisible(false)
    saveFullscreenAutoShowLyrics(false)

    const backedUp = collectLocalPrefs()
    assert.equal(backedUp[FULLSCREEN_TRACK_DETAILS_KEY], '0')
    assert.equal(backedUp[FULLSCREEN_AUTO_LYRICS_KEY], '0')

    globalThis.localStorage = createMemoryStorage()
    assert.equal(loadFullscreenTrackDetailsVisible(), true)
    assert.equal(loadFullscreenAutoShowLyrics(), true)

    restoreLocalPrefs(backedUp)
    assert.equal(loadFullscreenTrackDetailsVisible(), false)
    assert.equal(loadFullscreenAutoShowLyrics(), false)
  } finally {
    if (prev === undefined) delete globalThis.localStorage
    else globalThis.localStorage = prev
  }
})

test('FullscreenPlayer wires persisted toggles in the header and preserves manual lyrics opening', () => {
  const fullscreen = readFileSync(new URL('../src/components/FullscreenPlayer.jsx', import.meta.url), 'utf8')

  assert.match(fullscreen, /useState\(\(\) => loadFullscreenTrackDetailsVisible\(\)\)/)
  assert.match(fullscreen, /saveFullscreenTrackDetailsVisible\(next\)/)
  assert.match(fullscreen, /useState\(\(\) => loadFullscreenAutoShowLyrics\(\)\)/)
  assert.match(fullscreen, /saveFullscreenAutoShowLyrics\(next\)/)
  assert.match(fullscreen, /if \(!next\) setFullscreenPanel\(panel => \(panel === 'lyrics' \? 'none' : panel\)\)/)

  assert.match(fullscreen, /if \(!shouldAutoOpenFullscreenLyrics\(\{ opened, hasTrack: Boolean\(currentTrack\), turntableMode, autoShowLyrics \}\)\) return undefined/)
  assert.match(fullscreen, /\}, \[showFullscreen, turntableMode, autoShowLyrics\]\)/)

  const headerRightStart = fullscreen.indexOf('col-start-3 justify-self-end flex items-center gap-2')
  assert.ok(headerRightStart > -1)
  const headerRightEnd = fullscreen.indexOf('</div>', headerRightStart)
  const headerRight = fullscreen.slice(headerRightStart, headerRightEnd)
  assert.match(headerRight, /data-fullscreen-auto-lyrics-toggle=""/)
  assert.match(headerRight, /data-fullscreen-details-toggle=""/)
  assert.match(headerRight, /onClick=\{toggleAutoShowLyrics\}/)
  assert.match(headerRight, /onClick=\{toggleTrackDetails\}/)
  assert.match(headerRight, /autoShowLyrics \? <Captions size=\{15\} \/> : <CaptionsOff size=\{15\} \/>/)

  // Manual lyrics buttons on cover and turntable remain unconditionally available.
  assert.match(fullscreen, /onClick=\{\(\) => setFullscreenPanel\(p => p === 'lyrics' \? 'none' : 'lyrics'\)\}/)
})
