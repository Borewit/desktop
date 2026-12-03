// Summarizes active download queue progress for OS taskbar/dock progress bars
// (Windows, macOS, and Linux via Electron 45 D-Bus) and badge counts (macOS/Linux).
const ACTIVE_STATUSES = new Set(['downloading', 'queued', 'converting', 'indexing', 'paused'])

function summarizeDownloadProgress(jobs = []) {
  const active = Array.isArray(jobs) ? jobs.filter(job => job && ACTIVE_STATUSES.has(job.status)) : []
  if (active.length === 0) return { activeCount: 0, progress: -1, mode: 'none' }

  const allPaused = active.every(job => job.status === 'paused')
  const totalPct = active.reduce((sum, job) => {
    const raw = Number(job.progress)
    return sum + (Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : 0)
  }, 0)
  const average = Math.round((totalPct / (active.length * 100)) * 10000) / 10000

  // Show indeterminate bar when queued/starting jobs haven't reported any bytes yet.
  if (!allPaused && average === 0) {
    return { activeCount: active.length, progress: 2, mode: 'indeterminate' }
  }

  return {
    activeCount: active.length,
    progress: Math.min(1, Math.max(0.01, average)),
    mode: allPaused ? 'paused' : 'normal',
  }
}

function syncTaskbarDownloadProgress(jobs, { app, BrowserWindow, platform = process.platform } = {}) {
  const summary = summarizeDownloadProgress(jobs)

  try {
    const windows = BrowserWindow?.getAllWindows?.() || []
    for (const win of windows) {
      if (!win || win.isDestroyed?.()) continue
      if (typeof win.setProgressBar === 'function') {
        win.setProgressBar(summary.progress, { mode: summary.mode })
      }
    }
  } catch {}

  if ((platform === 'darwin' || platform === 'linux') && typeof app?.setBadgeCount === 'function') {
    try {
      app.setBadgeCount(summary.activeCount)
    } catch {}
  }

  return summary
}

module.exports = { ACTIVE_STATUSES, summarizeDownloadProgress, syncTaskbarDownloadProgress }
