/**
 * JARVIS as an app: no terminal, one window.
 *
 * `npm start` is for working on JARVIS — two servers in a terminal you keep
 * open. This is for using him. JARVIS.exe runs this script with no console; it
 * starts the brain in the background, serves the finished interface itself
 * (see face.mjs), opens it in a window of its own, and when that window is
 * closed it stops everything it started. The window is the app: open means
 * running, closed means stopped.
 *
 * What the servers print goes to %LOCALAPPDATA%\JARVIS\jarvis.log, since
 * there is no terminal to print it in.
 */

import { spawn } from 'node:child_process'
import { cpSync, createWriteStream, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { buildFace, buildIsStale, serveFace } from './face.mjs'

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

// The same step `npm start` takes: hand tracking's runtime, served from here.
if (existsSync('node_modules/@mediapipe/tasks-vision/wasm') && !existsSync('public/mediapipe/vision_wasm_internal.wasm')) {
  try {
    mkdirSync('public/mediapipe', { recursive: true })
    cpSync('node_modules/@mediapipe/tasks-vision/wasm', 'public/mediapipe', { recursive: true })
  } catch (err) {
    note(`could not copy the hand-tracking runtime: ${err.message}`)
  }
}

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
    spawn('cmd.exe', ['/c', 'start', '', `${FACE}/?shell=1`], { windowsHide: true, stdio: 'ignore' })
    return null
  }
  return spawn(
    edge,
    [
      `--app=${FACE}/?shell=1`,
      // One profile per browser: Chrome and Edge must not share one.
      `--user-data-dir=${join(HOME, /chrome\.exe$/i.test(edge) ? 'chrome-profile' : 'profile')}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--start-maximized',
    ],
    { stdio: 'ignore' },
  )
}

/* ------------------------------------------------------------------- main */

if (await bothUp()) {
  // Already running — started from a terminal, or a second double-click.
  // Show the window and leave the servers to whoever started them.
  note('JARVIS is already running; opening a window onto it')
  openWindow()
  setTimeout(() => process.exit(0), 500)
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
    const window = openWindow()
    if (window) {
      window.once('exit', () => {
        note('the window was closed')
        shutdown(0)
      })
      window.once('error', (err) => {
        note(`the window could not open: ${err.message}`)
        shutdown(1)
      })
    }
    // With no Edge there is no window to watch, so the servers stay up until
    // the computer is shut down or they are stopped by hand.
  }
}
