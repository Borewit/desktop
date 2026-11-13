// Update the cover in the source audio file, not only Lokal's artwork cache.
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')

function imageBuffer(imageData) {
  if (Buffer.isBuffer(imageData)) return imageData
  if (typeof imageData !== 'string') throw new Error('No image data provided')
  const match = imageData.match(/^data:image\/[a-z0-9.+-]+;base64,([\s\S]+)$/i)
  if (!match) throw new Error('Invalid image data')
  const bytes = Buffer.from(match[1], 'base64')
  if (!bytes.length) throw new Error('The selected image is empty')
  return bytes
}

/** Validate and normalize the selected image once for cache and embedded tags. */
async function normalizeArtwork(imageData) {
  const input = imageBuffer(imageData)
  try {
    return await sharp(input, { failOn: 'error', limitInputPixels: 40000000 })
      .rotate()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 90 })
      .toBuffer()
  } catch (error) {
    throw new Error(`Could not read the selected artwork: ${error?.message || 'invalid image'}`)
  }
}

/** Replace only the front-cover image, preserving other embedded picture types. */
async function writeEmbeddedArtwork(filePath, jpegBytes) {
  if (!filePath || !path.isAbsolute(filePath) || !fs.existsSync(filePath)) throw new Error('Audio file not found')
  try {
    const tagWriter = require('./tagWriter')
    const meta = await tagWriter.parse(filePath)
    const cover = {
      format: 'image/jpeg',
      type: 'Cover (front)',
      description: '',
      data: Buffer.from(jpegBytes),
    }
    await tagWriter.write(filePath, { picture: tagWriter.replaceFrontPicture(meta, cover) })
  } catch (error) {
    const busy = /EBUSY|EPERM|EACCES/i.test(String(error?.code || error?.message || ''))
    throw new Error(busy
      ? 'The audio file is in use or read-only'
      : `Could not embed artwork in the audio file: ${error?.message || String(error)}`)
  }
}

module.exports = { normalizeArtwork, writeEmbeddedArtwork }
