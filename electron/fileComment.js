// The comment tag inside the audio file -- written when it's changed in the
// tag editor. Only the ordinary comment is replaced (ID3v2: the COMM frame
// without a description); frames with one stay as they are -- a player's own
// (iTunNORM...) or a downloader's ("n": "Converted by ...").

const fs = require('fs')
const tagWriter = require('./tagWriter')

const text = value => String(value ?? '').trim()
const number = value => {
  const n = parseInt(value, 10)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** The ordinary comment, keeping ID3 comments that have a description. */
function commentPatch(meta, value) {
  const clean = String(value || '').replace(/\r\n?/g, '\n').trim()
  if (!tagWriter.isId3(meta)) return clean || null
  const existing = Array.isArray(meta.common.comments) ? meta.common.comments : []
  const frames = existing.filter(entry => entry && typeof entry === 'object' && String(entry.descriptor || '').trim())
  if (!clean) return frames.length ? frames : null
  const own = existing.find(entry => entry && typeof entry === 'object' && !String(entry.descriptor || '').trim())
  const language = /^[a-zA-Z]{3}$/.test(String(own?.language || '')) ? own.language : 'eng'
  return [...frames, { text: clean, language, descriptor: '' }]
}

/** Empty text removes the comment. */
async function writeFileComment(filePath, value) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('File not found')
  const clean = String(value || '').replace(/\r\n?/g, '\n').trim()
  try {
    await tagWriter.update(filePath, meta => ({ patch: { comments: commentPatch(meta, clean) } }))
  } catch (e) {
    throw tagWriter.writeError(e)
  }
  return clean
}

/**
 * The genre tag, one value per genre (ID3v2.4 TCON holds several; the tag
 * editor's genres). An empty list removes it.
 */
async function writeFileGenres(filePath, genres) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('File not found')
  const list = (Array.isArray(genres) ? genres : []).map(value => String(value || '').trim()).filter(Boolean)
  try {
    await tagWriter.write(filePath, { genres: list.length ? list : null })
  } catch (e) {
    throw tagWriter.writeError(e)
  }
}

// ------------------------------------------------------------- the tag editor
//
// What Edit Track saves goes into the file's tags as well as the library, so a
// rescan reads the same song back (it used to keep only the comment and the
// genres: a changed title or artist came back as before on the next scan).

// Each field: how the editor's value reaches the file's tag.
const TAG_FIELDS = {
  title: (patch, value) => { patch.title = text(value) || null },
  // A cleared artist takes the artist list with it: the reader would fill the
  // artist back in from a list left behind.
  artist: (patch, value) => {
    patch.artist = text(value) || null
    if (!patch.artist) patch.artists = null
  },
  album: (patch, value) => { patch.album = text(value) || null },
  album_artist: (patch, value) => { patch.albumArtist = text(value) || null },
  track_num: (patch, value) => { if (number(value)) patch.trackNumber = number(value); else patch.track = null },
  year: (patch, value) => { patch.year = number(value) || null },
  record_label: (patch, value) => { patch.labels = text(value) || null },
  genre: (patch, value) => { patch.genres = text(value) ? [text(value)] : null },
  genres: (patch, value) => {
    const list = (Array.isArray(value) ? value : String(value ?? '').split(',')).map(text).filter(Boolean)
    patch.genres = list.length ? list : null
  },
}

/** The fields of a tag editor save that live in the file (comment included). */
function fileTagEdits(data = {}) {
  const edits = {}
  for (const field of [...Object.keys(TAG_FIELDS), 'comment']) {
    if (data[field] !== undefined) edits[field] = data[field]
  }
  return edits
}

/**
 * Writes the tag editor's fields (see TAG_FIELDS, and `comment`) into the
 * file in one save. Fields left out stay as they are; an empty one is removed.
 */
async function writeFileTags(filePath, edits = {}) {
  const fields = Object.keys(fileTagEdits(edits))
  if (!fields.length) return
  if (!filePath || !fs.existsSync(filePath)) throw new Error('File not found')
  try {
    await tagWriter.update(filePath, meta => {
      const patch = {}
      for (const field of fields) {
        if (field === 'comment') patch.comments = commentPatch(meta, edits.comment)
        else TAG_FIELDS[field](patch, edits[field])
      }
      return { patch }
    })
  } catch (e) {
    throw tagWriter.writeError(e)
  }
}

module.exports = { writeFileComment, writeFileGenres, fileTagEdits, writeFileTags }
