import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { summarizeDownloadProgress, syncTaskbarDownloadProgress } = require('../electron/download/taskbarProgress')

test('summarizeDownloadProgress clears progress when no jobs are active', () => {
  assert.deepEqual(summarizeDownloadProgress([]), { activeCount: 0, progress: -1, mode: 'none' })
  assert.deepEqual(
    summarizeDownloadProgress([{ status: 'done', progress: 100 }, { status: 'error', progress: 50 }]),
    { activeCount: 0, progress: -1, mode: 'none' },
  )
})

test('summarizeDownloadProgress reports indeterminate for starting/queued jobs and averages active progress', () => {
  assert.deepEqual(
    summarizeDownloadProgress([{ status: 'queued', progress: 0 }, { status: 'downloading', progress: 0 }]),
    { activeCount: 2, progress: 2, mode: 'indeterminate' },
  )
  assert.deepEqual(
    summarizeDownloadProgress([
      { status: 'downloading', progress: 50 },
      { status: 'queued', progress: 0 },
      { status: 'done', progress: 100 },
    ]),
    { activeCount: 2, progress: 0.25, mode: 'normal' },
  )
})

test('summarizeDownloadProgress reports paused mode when all active jobs are paused', () => {
  assert.deepEqual(
    summarizeDownloadProgress([{ status: 'paused', progress: 40 }, { status: 'paused', progress: 80 }]),
    { activeCount: 2, progress: 0.6, mode: 'paused' },
  )
})

test('syncTaskbarDownloadProgress updates window progress bar and Linux/macOS badge count', () => {
  const progressCalls = []
  const badgeCalls = []
  const fakeWindow = {
    isDestroyed: () => false,
    setProgressBar: (progress, opts) => progressCalls.push({ progress, opts }),
  }
  const fakeApp = { setBadgeCount: count => badgeCalls.push(count) }
  const fakeBW = { getAllWindows: () => [fakeWindow] }

  syncTaskbarDownloadProgress([{ status: 'downloading', progress: 60 }], { app: fakeApp, BrowserWindow: fakeBW, platform: 'linux' })
  assert.deepEqual(progressCalls.at(-1), { progress: 0.6, opts: { mode: 'normal' } })
  assert.equal(badgeCalls.at(-1), 1)

  syncTaskbarDownloadProgress([], { app: fakeApp, BrowserWindow: fakeBW, platform: 'linux' })
  assert.deepEqual(progressCalls.at(-1), { progress: -1, opts: { mode: 'none' } })
  assert.equal(badgeCalls.at(-1), 0)
})

test('Electron 45 disableWakeLocks setting is wired in main.js and Settings.jsx', () => {
  const root = path.resolve(import.meta.dirname, '..')
  const mainJs = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8')
  const settingsJsx = fs.readFileSync(path.join(root, 'src', 'pages', 'Settings.jsx'), 'utf8')

  assert.match(mainJs, /disableWakeLocks:\s*allowsSleepDuringPlayback\(\)/)
  assert.match(mainJs, /allow_sleep_during_playback/)
  assert.match(settingsJsx, /allow_sleep_during_playback/)
})
