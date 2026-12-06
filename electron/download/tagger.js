// Finishing touches on a downloaded file, written with music-metadata's tag
// writer:
//   - lyrics: LRC/plain in the standard tag, Lokal's timings in LOKAL_LYRICS
//   - a square cover: YouTube thumbnails are 16:9 video frames, so the art is
//     cropped from the middle (the album art sits there on "Topic" uploads)
//   - "Artist - Song" titles lose the repeated artist
// Every step is best-effort: a file that can't be tagged is still a download.

const { PRIVATE_TAG } = require('../lyrics/embedded')
const { lyricsPatch } = require('../lyrics/fileLyrics')
const tagWriter = require('../tagWriter')

let sharpLib = null
function sharp() {
  if (sharpLib === null) {
    try { sharpLib = require('sharp') } catch { sharpLib = false }
  }
  return sharpLib || null
}

const WIDE = 1.15

/** What the file says about itself, for the lyrics lookup. */
async function readInfo(filePath) {
  try {
    const meta = await tagWriter.parse(filePath, { duration: true })
    const common = meta.common || {}
    const artists = Array.isArray(common.artists) ? common.artists.filter(Boolean) : []
    const artist = common.artist || common.albumArtists?.[0] || common.albumArtist || ''
    const lyrics = Array.isArray(common.lyrics) ? common.lyrics : []
    return {
      title: common.title || '',
      artist: artists.length ? artists.join(', ') : artist,
      album: common.album || '',
      duration: Number(meta.format?.duration) || 0,
      hasLyrics: lyrics.some(entry => String(entry?.text || '').trim() || entry?.syncText?.length),
      hasCover: !!frontCover(meta),
    }
  } catch {
    return null
  }
}

/** The front cover if the file says which picture that is, else the first one. */
function frontCover(meta) {
  return tagWriter.frontPicture(meta?.common?.picture)
}

async function squareCover(meta) {
  const s = sharp()
  const picture = frontCover(meta)
  const bytes = tagWriter.pictureBytes(picture)
  if (!s || !bytes?.length) return null
  const image = Buffer.from(bytes)
  const info = await s(image).metadata()
  if (!info.width || !info.height || info.width / info.height < WIDE) return null
  const side = Math.min(info.width, info.height)
  const left = Math.floor((info.width - side) / 2)
  const top = Math.floor((info.height - side) / 2)
  const jpeg = await s(image).extract({ left, top, width: side, height: side }).jpeg({ quality: 92 }).toBuffer()
  return [{
    format: 'image/jpeg',
    type: 'Cover (front)',
    description: 'Cover',
    data: jpeg,
  }]
}

/** Replace only demonstrably small artwork on newly downloaded addon tracks.
 * Regular library files and manually edited artwork never request this policy.
 * A missing/broken original does not count as a user-chosen high-res cover.
 */
async function shouldUpgradeEmbeddedCover(existingBytes, sourceBytes) {
  const s = sharp()
  if (!s || !sourceBytes?.length) return false
  try {
    const candidate = await s(Buffer.from(sourceBytes), { limitInputPixels: 16 * 1024 * 1024 }).metadata()
    const candidateSide = Math.min(candidate.width || 0, candidate.height || 0)
    if (!candidateSide) return false
    if (!existingBytes?.length) return true
    let currentSide = 0
    try {
      const current = await s(Buffer.from(existingBytes), { limitInputPixels: 16 * 1024 * 1024 }).metadata()
      currentSide = Math.min(current.width || 0, current.height || 0)
    } catch { /* damaged embedded picture */ }
    // Do not overwrite a good 640px+ cover or exchange similarly sized art.
    // This is *not* a metadata/album similarity guess.
    return currentSide < 640 && candidateSide >= Math.max(320, currentSide * 1.5)
  } catch { return false }
}

function isPlaceholderAlbum(value) {
  const album = String(value ?? '').trim()
  return !album || /^(?:unknown(?:\s+album)?|untitled(?:\s+album)?|n\/?a|none|null|undefined)$/i.test(album)
}

function stripArtistPrefix(title, artist) {
  const t = String(title || '')
  const a = String(artist || '').split(/,|&| feat\.? | ft\.? /i)[0].trim()
  if (!t || !a) return t
  const prefix = new RegExp(`^${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+[-–—]\\s+`, 'i')
  const stripped = t.replace(prefix, '').trim()
  return stripped || t
}

/**
 * @param changes { lyrics?: string|null, privateLyrics?: string|null, squareCover?: bool, cleanTitle?: bool }
 * @returns { lyrics: bool, cover: bool, title: string|null } -- what was actually changed
 */
async function applyTags(filePath, changes = {}) {
  const done = { lyrics: false, cover: false, title: null }
  try {
    // Reading the tags and writing the patch built from them is one transaction.
    await tagWriter.update(filePath, async meta => {
      const patch = {}
      const appTags = {}
      const common = meta.common || {}
      if (changes.lyrics) {
        patch.lyrics = lyricsPatch(meta, changes.lyrics)
        if (changes.privateLyrics) appTags[PRIVATE_TAG] = changes.privateLyrics
        done.lyrics = true
      }
      if (changes.squareCover) {
        try {
          const picture = await squareCover(meta)
          if (picture) { patch.picture = picture; done.cover = true }
        } catch {}
      }
      if (changes.album && isPlaceholderAlbum(common.album)) { patch.album = changes.album; done.album = changes.album }
      // A source's details (an addon's): only where the file has none.
      if (changes.year && !common.year) { patch.year = changes.year; done.year = changes.year }
      if (changes.track && !common.trackNumber) { patch.trackNumber = changes.track; done.track = changes.track }
      if (changes.disc && !common.discNumber) { patch.discNumber = changes.disc; done.disc = changes.disc }
      if (changes.isrc && !common.isrcs?.length) { patch.isrcs = changes.isrc; done.isrc = changes.isrc }
      if (changes.genre && !(common.genres || []).length) { patch.genres = [changes.genre]; done.genre = changes.genre }
      // Addon downloads can contain yt-dlp's undersized cover already. A
      // better same-source image should replace that thumbnail, but only when
      // measured pixels justify it. Never overwrite a decent embedded cover.
      if (changes.coverBytes) {
        try {
          const picture = frontCover(meta)
          const existing = tagWriter.pictureBytes(picture)
          const replace = !picture || (changes.upgradeLowResolutionCover &&
            await shouldUpgradeEmbeddedCover(existing, changes.coverBytes))
          if (replace) {
            patch.picture = [{
              format: changes.coverMime || 'image/jpeg',
              type: 'Cover (front)',
              description: 'Cover',
              data: Buffer.from(changes.coverBytes),
            }]
            done.cover = true
          }
        } catch {}
      }
      if (changes.title || changes.artist) {
        if (changes.title && changes.title !== common.title) { patch.title = changes.title; done.title = changes.title }
        // The reader prefers a stored artist list, so drop it with the old credit.
        if (changes.artist) { patch.artist = changes.artist; patch.artists = null; done.artist = changes.artist }
      }
      if (changes.cleanTitle) {
        const next = stripArtistPrefix(common.title, common.artist)
        if (next && next !== common.title) { patch.title = next; done.title = next }
      }
      return Object.keys(patch).length || Object.keys(appTags).length ? { patch, appTags } : null
    })
  } catch {
    return { lyrics: false, cover: false, title: null }
  }
  return done
}

/**
 * A small square picture of the file's cover, as a data: URL, for the
 * download list (works the same on desktop and in a browser). Null when the
 * file has no cover.
 */
async function coverThumbnail(filePath, size = 96) {
  const s = sharp()
  if (!s) return null
  let bytes = null
  try {
    bytes = tagWriter.pictureBytes(frontCover(await tagWriter.parse(filePath)))
  } catch { return null }
  if (!bytes?.length) return null
  try {
    const jpeg = await s(bytes).resize(size, size, { fit: 'cover' }).jpeg({ quality: 78 }).toBuffer()
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`
  } catch { return null }
}

/** The same kind of thumbnail from an image file (e.g. the library's artwork for a track). */
async function imageThumbnail(imagePath, size = 96) {
  const s = sharp()
  if (!s || !imagePath) return null
  try {
    const jpeg = await s(imagePath).resize(size, size, { fit: 'cover' }).jpeg({ quality: 78 }).toBuffer()
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`
  } catch { return null }
}

module.exports = { readInfo, applyTags, stripArtistPrefix, isPlaceholderAlbum, coverThumbnail, imageThumbnail, shouldUpgradeEmbeddedCover }
