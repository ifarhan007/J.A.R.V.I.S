/**
 * JARVIS as an app: no terminal, one window.
 *
 * `npm start` is for working on JARVIS — two servers in a terminal you keep
 * open. This is for using him. JARVIS.exe runs this script with no console; it
 * starts the brain in the background, serves the finished interface itself
 * (see face.mjs), and opens it in a window of its own. Run by JARVIS.exe it
 * answers to the tray icon (see "tray" below): closing the window hides him,
 * and the tray's Quit stops everything. Run by hand, closing the window stops
 * everything.
 *
 * What the servers print goes to %LOCALAPPDATA%\JARVIS\jarvis.log, since
 * there is no terminal to print it in.
 */

import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { buildFace, buildIsStale, serveFace, vendorRuntimes } from './face.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(ROOT)

// Outside the project on purpose: the browser profile is large, changes
// constantly, and has no business next to the code (the development server,
// which watches the project, used to trip over its locked files).
const HOME = join(process.env.LOCALAPPDATA ?? join(ROOT, '..'), 'JARVIS')
mkdirSync(HOME, { recursive: true })
const log = createWriteStream(join(HOME, 'jarvis.log'), { flags: 'w' })
const note = (line) => log.write(`[app] ${new Date().toLocaleTimeString()} ${line}\n`)

const FACE_PORT = 5173
const BRIDGE_PORT = Number(process.env.JARVIS_BRIDGE_PORT ?? 8787)
const FACE = `http://localhost:${FACE_PORT}`

if (existsSync('.env.local') && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile('.env.local')
  } catch (err) {
    note(`could not read .env.local: ${err.message}`)
  }
}

// The same step `npm start` takes: the runtimes for hand tracking and for the
// neural voice, served from here because the page may not load them from a CDN.
vendorRuntimes((message) => note(message))

async function answers(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1500) })
    return true
  } catch {
    return false
  }
}

const bothUp = async () =>
  (await answers(`http://127.0.0.1:${BRIDGE_PORT}/health`)) && (await answers(FACE))

/**
 * Which Windows account the running bridge belongs to. Every account on the
 * PC shares the same ports, so a JARVIS left running on another account
 * answers here too — and a window onto it would open apps on *that* account's
 * screen, where nobody can see them.
 */
async function bridgeUser() {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/health`, { signal: AbortSignal.timeout(1500) })
    return String((await res.json()).user ?? '')
  } catch {
    return ''
  }
}

/**
 * Boot mode (--boot): JARVIS is this Windows account's whole screen, started
 * by Windows at sign-in in place of the desktop and taskbar. There is nothing
 * behind his window, so closing it brings it straight back.
 */
const BOOT = process.argv.includes('--boot')
const PAGE = `${FACE}/?shell=1${BOOT ? '&boot=1' : ''}`

/* ---------------------------------------------------------------- servers */

const children = []
let stopping = false

function start(name, args) {
  // windowsHide: these are console programs, and without it each would open
  // a terminal window of its own — the very thing this script exists to avoid.
  const child = spawn(process.execPath, args, { cwd: ROOT, env: process.env, windowsHide: true })
  child.stdout.on('data', (d) => log.write(d))
  child.stderr.on('data', (d) => log.write(d))
  child.once('exit', (code) => {
    if (stopping) return
    // Half of JARVIS is no JARVIS. Stop the rest rather than leave a window
    // that looks alive and cannot answer.
    note(`${name} stopped unexpectedly (${code}); shutting down`)
    shutdown(1)
  })
  children.push(child)
}

function shutdown(code) {
  if (stopping) return
  stopping = true
  note('stopping')
  for (const child of children) {
    // /T takes the helpers each server started with it; a plain kill on
    // Windows would leave them running with nothing to talk to.
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } catch {
      /* already gone */
    }
  }
  setTimeout(() => process.exit(code), 800)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

/* ----------------------------------------------------------------- window */

/**
 * Chrome if it is installed, Edge if not. Every Windows machine has Edge, so
 * the app always finds a window to open; Chrome is the owner's preference.
 */
function browserPath() {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
  for (const app of [['Google', 'Chrome', 'Application', 'chrome.exe'], ['Microsoft', 'Edge', 'Application', 'msedge.exe']]) {
    for (const root of roots) {
      const candidate = root && join(root, ...app)
      if (candidate && existsSync(candidate)) return candidate
    }
  }
  return null
}

/**
 * The interface, in a window of its own: no tabs, no address bar. It gets a
 * browser profile of its own too, for one reason — a window opened in your
 * everyday Edge is handed to the Edge that is already running, and there is
 * then no way to tell when *this* window was closed. With its own profile the
 * window is its own process, and its exit is the signal to stop. (The same
 * holds for Chrome, which is used instead when it is installed.)
 */
function openWindow() {
  const edge = browserPath()
  if (!edge) {
    note('neither Chrome nor Edge was found; opening the default browser instead')
    spawn('cmd.exe', ['/c', 'start', '', PAGE], { windowsHide: true, stdio: 'ignore' })
    return null
  }
  return spawn(
    edge,
    [
      `--app=${PAGE}`,
      // One profile per browser: Chrome and Edge must not share one.
      `--user-data-dir=${join(HOME, /chrome\.exe$/i.test(edge) ? 'chrome-profile' : 'profile')}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--start-maximized',
    ],
    { stdio: 'ignore' },
  )
}

/* ------------------------------------------------------------------- tray */

/**
 * Run from JARVIS.exe with --tray, this script answers to the tray icon:
 * it says "ready" when JARVIS is up and "closed" when his window is closed,
 * and takes "open" and "quit" in return. Closing the window then only hides
 * him — the tray's Quit is what stops him. Run without --tray (by hand), the
 * old rule holds: close the window and everything stops.
 */
const TRAY = process.argv.includes('--tray')
const tell = (word) => {
  if (TRAY) process.stdout.write(`${word}\n`)
}

/** The window this script opened and is watching, while it is open. */
let current = null

function showWindow(onClose) {
  if (current) return
  const window = openWindow()
  if (!window) return
  current = window
  window.once('exit', () => {
    if (current === window) current = null
    note('the window was closed')
    onClose()
  })
  window.once('error', (err) => {
    if (current === window) current = null
    note(`the window could not open: ${err.message}`)
  })
}

/** When his window last closed, for spotting a window that will not stay open. */
const closes = []

function afterClose() {
  if (BOOT) {
    // Nothing is behind him, so the window comes back. If it keeps dying
    // straight away, something is wrong with the browser: say so rather than
    // flash a window on and off for ever.
    const now = Date.now()
    closes.push(now)
    while (closes.length && now - closes[0] > 30_000) closes.shift()
    if (closes.length >= 5) {
      note('the window keeps closing; giving up')
      tell('failed')
      shutdown(1)
      return
    }
    setTimeout(() => showWindow(afterClose), 600)
    return
  }
  if (TRAY) tell('closed')
  else shutdown(0)
}

if (TRAY) {
  let pending = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    pending += chunk
    let nl
    while ((nl = pending.indexOf('\n')) >= 0) {
      const command = pending.slice(0, nl).trim()
      pending = pending.slice(nl + 1)
      if (command === 'open') showWindow(afterClose)
      else if (command === 'quit') shutdown(0)
    }
  })
  // The tray icon has gone — quit, logged off, or killed. Nothing should
  // outlive it.
  process.stdin.on('end', () => shutdown(0))
}

/* ------------------------------------------------------------------- main */

const owner = await bridgeUser()
const mine = userInfo().username

if (owner && owner.toLowerCase() !== mine.toLowerCase()) {
  // Started on another Windows account and still running there.
  note(`JARVIS is already running on the Windows account "${owner}"`)
  tell(`busy ${owner}`)
  setTimeout(() => process.exit(1), 300)
} else if (await bothUp()) {
  // Already running — started from a terminal with `npm start`. Show the
  // window and leave the servers to whoever started them.
  note('JARVIS is already running; opening a window onto it')
  if (TRAY) {
    tell('ready')
    showWindow(afterClose)
  } else {
    openWindow()
    setTimeout(() => process.exit(0), 500)
  }
} else {
  note('starting the brain')
  start('bridge', ['bridge/server.mjs'])

  // The face: the finished build, rebuilt first only if the code or the
  // settings changed since last time. Built while the brain starts up.
  if (await buildIsStale(ROOT)) {
    note('the interface changed since it was last built; building it (a few seconds)')
    if (!(await buildFace(ROOT, log))) {
      note('the interface did not build; the messages above say why')
      shutdown(1)
    }
  }
  if (!stopping) {
    const face = await serveFace(ROOT, FACE_PORT)
    if (!face.ok) {
      note(`port ${FACE_PORT} is taken by something else, so the interface cannot be served`)
      shutdown(1)
    } else {
      note('serving the interface')
      process.once('exit', face.close)
    }
  }

  const deadline = Date.now() + 60_000
  while (!(await bothUp())) {
    if (stopping) break
    if (Date.now() > deadline) {
      note('the servers did not come up within a minute')
      shutdown(1)
      break
    }
    await new Promise((r) => setTimeout(r, 300))
  }

  if (!stopping) {
    note('ready; opening the window')
    tell('ready')
    showWindow(afterClose)
    // With no browser found there is no window to watch, so the servers stay
    // up until the tray's Quit, or the computer is shut down.
  } else {
    tell('failed')
  }
}
