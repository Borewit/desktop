// Full-screen player toggle preferences remembered across sessions and
// included in local preference backups (lokal-* keys).

export const FULLSCREEN_TRACK_DETAILS_KEY = 'lokal-fullscreen-track-details'
export const FULLSCREEN_AUTO_LYRICS_KEY = 'lokal-fullscreen-auto-lyrics'

function defaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function readBoolPref(key, defaultValue = true, storage = defaultStorage()) {
  try {
    const raw = storage?.getItem(key)
    if (raw === '0') return false
    if (raw === '1') return true
    return defaultValue
  } catch {
    return defaultValue
  }
}

function writeBoolPref(key, value, storage = defaultStorage()) {
  try {
    storage?.setItem(key, value ? '1' : '0')
  } catch {}
}

/** Whether fullscreen track details (quality badge, seek bar, title/artist/album) are shown. */
export function loadFullscreenTrackDetailsVisible(storage) {
  return readBoolPref(FULLSCREEN_TRACK_DETAILS_KEY, true, storage)
}

export function saveFullscreenTrackDetailsVisible(visible, storage) {
  writeBoolPref(FULLSCREEN_TRACK_DETAILS_KEY, Boolean(visible), storage)
}

/** Whether entering fullscreen automatically opens the lyrics side panel when lyrics exist. */
export function loadFullscreenAutoShowLyrics(storage) {
  return readBoolPref(FULLSCREEN_AUTO_LYRICS_KEY, true, storage)
}

export function saveFullscreenAutoShowLyrics(enabled, storage) {
  writeBoolPref(FULLSCREEN_AUTO_LYRICS_KEY, Boolean(enabled), storage)
}

/**
 * Decide whether entering fullscreen should attempt to auto-open the lyrics
 * side panel for the current track.
 */
export function shouldAutoOpenFullscreenLyrics({ opened, hasTrack, turntableMode, autoShowLyrics }) {
  return Boolean(opened && hasTrack && !turntableMode && autoShowLyrics)
}
