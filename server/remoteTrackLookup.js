const { splitArtists, keepCommaSet } = require('../electron/artistSplit')
const { titleKey } = require('../electron/recordingIdentity')
const { cleanTransferMetadata } = require('../electron/transferArtifacts')

function validateTrackLookupIds(ids) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 ||
      ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 512) ||
      new Set(ids).size !== ids.length) {
    return 'Expected 1–100 unique non-empty track IDs'
  }
  return null
}

function findTrackRows(db, ids) {
  const placeholders = ids.map(() => '?').join(',')
  return db.prepare(`
    SELECT t.* FROM tracks t
    WHERE t.id IN (${placeholders}) AND t.file_path NOT LIKE 'ghost://%'
  `).all(...ids)
}

function validateTrackMatchDescriptors(tracks) {
  if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > 500 ||
      tracks.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
    return 'Expected 1–500 track descriptors'
  }
  return null
}

function foldLatin(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFKC')
}

function normKey(value) {
  return foldLatin(value)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
}

function cleanedTitleKey(title, artist) {
  const cleaned = cleanTransferMetadata({ title, artist })
  return normKey(titleKey(cleaned.title))
}

function leadArtistKey(title, artist, albumArtist) {
  const cleaned = cleanTransferMetadata({ title, artist })
  const rawArtist = cleaned.artist.trim()
  const owner = String(albumArtist || '').trim()
  const split = value => splitArtists(String(value || '').replace(/;|\s\/\s/g, ', '), keepCommaSet())
  const ownerKey = normKey(owner)
  const matchingOwner = ownerKey && split(rawArtist).some(credit => normKey(credit) === ownerKey)
  const chosen = matchingOwner ? split(owner)[0] : split(rawArtist)[0]
  return normKey(chosen || rawArtist)
}

function recordingKeyFor(track) {
  const duration = Number(track?.duration)
  if (!Number.isFinite(duration) || duration <= 0) return null
  const artist = leadArtistKey(track?.title, track?.artist, track?.album_artist ?? track?.albumArtist)
  const title = cleanedTitleKey(track?.title, track?.artist)
  if (!artist || !title) return null
  return `${artist}\0${title}`
}

function matchesSplitCredit(desktop, phone) {
  const owner = normKey(desktop.album_artist)
  const desktopArtist = normKey(leadArtistKey(desktop.title, desktop.artist, desktop.album_artist))
  const phoneArtist = normKey(leadArtistKey(phone.title, phone.artist, phone.album_artist ?? phone.albumArtist))
  if (!owner || owner !== desktopArtist || !phoneArtist || phoneArtist === desktopArtist) return false
  const localAlbum = normKey(phone.album)
  const pcAlbum = normKey(desktop.album)
  if (!localAlbum || !pcAlbum || localAlbum !== pcAlbum) return false
  if (Math.abs(Number(phone.duration) - Number(desktop.duration)) > 1) return false
  const cleaned = cleanTransferMetadata({ title: desktop.title, artist: desktop.artist })
  const match = /\b(?:with|feat\.?|ft\.?|featuring)\s+([^)\]]*)/i.exec(cleaned.title)
  if (!match || !match[1].trim()) return false
  const credits = splitArtists(match[1].replace(/;|\s\/\s/g, ', '), keepCommaSet())
  return credits.some(credit => normKey(credit) === phoneArtist)
}

function pickUniqueDesktopId(matches) {
  if (!matches.length) return null
  if (matches.length === 1) return String(matches[0].id)
  const desktopOwned = matches.filter(row => String(row.download_source || '') !== 'mobile')
  if (desktopOwned.length === 1) return String(desktopOwned[0].id)
  return null
}

function matchTrackDescriptors(db, descriptors) {
  const rows = db.prepare(`
    SELECT id, title, artist, album, album_artist, duration, file_hash, download_source
    FROM tracks
    WHERE file_path NOT LIKE 'ghost://%'
  `).all()
  const byHash = new Map()
  const byRecording = new Map()
  const byTitle = new Map()
  for (const row of rows) {
    if (!row?.id) continue
    const hash = typeof row.file_hash === 'string' ? row.file_hash.trim().toLowerCase() : ''
    if (/^[0-9a-f]{64}$/.test(hash)) {
      if (!byHash.has(hash)) byHash.set(hash, [])
      byHash.get(hash).push(row)
    }
    const rKey = recordingKeyFor(row)
    if (rKey) {
      if (!byRecording.has(rKey)) byRecording.set(rKey, [])
      byRecording.get(rKey).push(row)
    }
    const tKey = cleanedTitleKey(row.title, row.artist)
    if (tKey) {
      if (!byTitle.has(tKey)) byTitle.set(tKey, [])
      byTitle.get(tKey).push(row)
    }
  }

  return descriptors.map(item => {
    const hash = typeof item.file_hash === 'string' ? item.file_hash.trim().toLowerCase() : ''
    if (/^[0-9a-f]{64}$/.test(hash)) {
      const hashId = pickUniqueDesktopId(byHash.get(hash) || [])
      if (hashId) return hashId
    }
    const duration = Number(item.duration)
    if (!Number.isFinite(duration) || duration <= 0) return null
    const rKey = recordingKeyFor(item)
    if (!rKey) return null
    const targetAlbum = normKey(item.album)
    const direct = (byRecording.get(rKey) || []).filter(row => {
      if (Math.abs(Number(row.duration) - duration) > 2) return false
      const rowAlbum = normKey(row.album)
      return !targetAlbum || !rowAlbum || rowAlbum === targetAlbum
    })
    if (direct.length) return pickUniqueDesktopId(direct)
    const tKey = cleanedTitleKey(item.title, item.artist)
    if (!tKey) return null
    const splitMatches = (byTitle.get(tKey) || []).filter(row => matchesSplitCredit(row, item))
    return pickUniqueDesktopId(splitMatches)
  })
}

module.exports = {
  findTrackRows,
  validateTrackLookupIds,
  validateTrackMatchDescriptors,
  matchTrackDescriptors,
}
