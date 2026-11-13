// Shared access to music-metadata's writer.
//
// The app used node-taglib-sharp for every tag write. music-metadata's writer
// is async and only rewrites ID3v2.4 in place, so this module centralises the
// two things the individual callers should not repeat:
//   - upgrading an existing ID3v2.2/2.3 tag by reading its common fields first
//     (replaceId3 discards unspecified fields);
//   - carrying Lokal's own LOKAL_ADDED / LOKAL_LYRICS tags through that upgrade
//     and mapping them to the format's native field name.
const mm = require('./musicMetadata')

const APP_TAGS = ['LOKAL_ADDED', 'LOKAL_LYRICS']

function tagTypes(meta) {
  return Array.isArray(meta?.format?.tagTypes) ? meta.format.tagTypes : []
}

function isMp4(meta) {
  return /M4A|MP4|isom|mp4/i.test(String(meta?.format?.container || ''))
}

function isVorbis(meta) {
  return tagTypes(meta).includes('vorbis') || /^(FLAC|Ogg)/i.test(String(meta?.format?.container || ''))
}

function isId3(meta) {
  if (isMp4(meta) || isVorbis(meta)) return false
  return tagTypes(meta).some(type => /^ID3v/.test(type)) ||
    /^(MPEG|ADTS|WAVE|RIFF)/i.test(String(meta?.format?.container || ''))
}

function needsReplaceId3(meta) {
  return isId3(meta) && tagTypes(meta).some(type => /^ID3v2\.[23]$/.test(type))
}

function appTagKey(meta, name) {
  if (isMp4(meta)) return `----:com.apple.iTunes:${name}`
  // Vorbis comments, ASF attributes and APEv2 items take the plain name.
  return isId3(meta) ? `TXXX:${name}` : name
}

function textValue(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const text = value.map(textValue).filter(Boolean)
    return text.length ? text.join(', ') : ''
  }
  if (value && typeof value === 'object') {
    if (typeof value.text === 'string') return value.text
    if (typeof value.description === 'string' && typeof value.value === 'string') return value.value
  }
  return ''
}

/** Lokal's own tags as currently stored in the file, keyed by tag name. */
function appTags(meta) {
  const found = {}
  for (const tag of Object.values(meta?.native || {}).flat()) {
    if (!tag || typeof tag.id !== 'string') continue
    for (const name of APP_TAGS) {
      if (tag.id === name || tag.id === `TXXX:${name}` || tag.id === `----:com.apple.iTunes:${name}`) {
        const text = textValue(tag.value)
        if (text) found[name] = text
      }
    }
  }
  return found
}

/** The picture the app treats as the cover: front cover first, else the first one. */
function frontPicture(pictures) {
  const list = Array.isArray(pictures) ? pictures : []
  return list.find(picture => /front/i.test(String(picture?.type || ''))) || list[0] || null
}

/**
 * The picture list after replacing the front cover.
 *
 * MP4 `covr` has no picture type: the reader gives every image an undefined
 * type, so appending would add another "cover" on each edit. Replace the
 * primary (first) image in place instead. Other formats keep pictures that are
 * explicitly not a front cover.
 */
function replaceFrontPicture(meta, cover) {
  const current = Array.isArray(meta?.common?.picture) ? meta.common.picture : []
  if (isMp4(meta)) {
    return current.length ? [cover, ...current.slice(1)] : [cover]
  }
  return [...current.filter(picture => picture && !/front/i.test(String(picture.type || ''))), cover]
}

function pictureBytes(picture) {
  if (!picture?.data) return null
  return Buffer.from(picture.data)
}

/** Turn a low-level filesystem error into the message the UI already shows. */
function writeError(error, fallback) {
  const busy = /EBUSY|EPERM|EACCES/i.test(String(error?.code || error?.message || ''))
  return new Error(busy ? 'The file is in use or read-only' : (error?.message || fallback || String(error)))
}

async function parse(filePath, options = {}) {
  return mm.parseFile(filePath, { duration: false, skipCovers: false, ...options })
}

/**
 * Write a tag patch with music-metadata.
 *
 * `appTags` carries Lokal's own tags ({ LOKAL_ADDED: '...', LOKAL_LYRICS: null })
 * and is mapped to the right native field for the file's format.
 */
async function write(filePath, patch = {}, { appTags: appValues = {}, options = {} } = {}) {
  const meta = await parse(filePath)
  const replaceId3 = needsReplaceId3(meta)
  const finalPatch = replaceId3 ? { ...meta.common, ...patch } : { ...patch }
  // The reader exposes the year as both `year` and `date`. The writer prefers
  // an explicit date, so a year-only edit would otherwise keep the old date.
  if (replaceId3 && patch.year !== undefined && patch.date === undefined) delete finalPatch.date
  // The parsed chapters come along with the common fields, but only MP4 can
  // write chapters: an MP3 with chapter frames would be refused.
  if (replaceId3 && patch.chapters === undefined) delete finalPatch.chapters
  const native = { ...(finalPatch.native || {}) }
  // replaceId3 drops fields the writer does not know about, so carry the app's
  // own native tags forward explicitly.
  if (replaceId3) {
    for (const [name, value] of Object.entries(appTags(meta))) {
      native[appTagKey(meta, name)] = value
    }
  }
  for (const [name, value] of Object.entries(appValues)) {
    native[appTagKey(meta, name)] = value == null ? null : String(value)
  }
  if (Object.keys(native).length) finalPatch.native = native
  return mm.updateFile(filePath, finalPatch, replaceId3 ? { ...options, replaceId3: true } : options)
}

module.exports = {
  APP_TAGS,
  appTagKey,
  appTags,
  frontPicture,
  isId3,
  isMp4,
  isVorbis,
  needsReplaceId3,
  parse,
  pictureBytes,
  replaceFrontPicture,
  tagTypes,
  write,
  writeError,
}
