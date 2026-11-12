/**
 * Operating the computer JARVIS runs on.
 *
 * This is what lets the dashboard behave like a shell for the machine: open an
 * application, a folder, a website or a settings page; change the volume; lock
 * the screen; sleep, restart or shut down.
 *
 * It is deliberately NOT a command line. Every action here is a named verb
 * with a narrow argument, and nothing a caller supplies is ever handed to a
 * shell to interpret:
 *
 *   - applications are started by matching a name against a built-in table and
 *     the shortcuts already in the Start menu — an installed program can be
 *     opened, an arbitrary path or command cannot;
 *   - folders come from a fixed list of the user's own (Documents, Downloads…);
 *   - websites must be plain http(s) URLs;
 *   - shutdown and restart always carry a thirty second delay, during which
 *     Windows shows its own warning and `cancel` calls it off.
 *
 * It is off unless JARVIS_PC_CONTROL=1. A fresh clone stays read-only, as the
 * README promises; turning this on is a decision about your own machine.
 *
 * Windows only. Elsewhere every action reports that it is unavailable.
 */

import { execFile, spawn } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'

const WIN = process.platform === 'win32'

export const PC_CONTROL = process.env.JARVIS_PC_CONTROL === '1'

/** Seconds of warning before a shutdown or restart takes effect. */
const POWER_DELAY = 30

const ok = (message) => ({ ok: true, message })
const fail = (message) => ({ ok: false, message })

/** Start something and let it go — never waits, never inherits our output. */
function launch(file, args = []) {
  return new Promise((resolve) => {
    try {
      const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false })
      child.once('error', () => resolve(false))
      child.once('spawn', () => {
        child.unref()
        resolve(true)
      })
    } catch {
      resolve(false)
    }
  })
}

/** Hand a file, folder or URI to Windows to open with whatever owns it. */
const shellOpen = (target) => launch('explorer.exe', [target])

function run(file, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true }, (err) => resolve(!err))
  })
}

/* ------------------------------------------------------------ applications */

/**
 * Things every Windows machine has, by the names people call them. The value
 * is either a program on the PATH or a URI Windows knows how to open.
 */
const BUILT_IN = {
  notepad: 'notepad.exe',
  calculator: 'calc.exe',
  calc: 'calc.exe',
  paint: 'mspaint.exe',
  'file explorer': 'explorer.exe',
  explorer: 'explorer.exe',
  files: 'explorer.exe',
  'task manager': 'taskmgr.exe',
  'command prompt': 'cmd.exe',
  cmd: 'cmd.exe',
  powershell: 'powershell.exe',
  terminal: 'wt.exe',
  'windows terminal': 'wt.exe',
  'snipping tool': 'snippingtool.exe',
  'control panel': 'control.exe',
  settings: 'ms-settings:',
  'microsoft store': 'ms-windows-store:',
  store: 'ms-windows-store:',
  camera: 'microsoft.windows.camera:',
  photos: 'ms-photos:',
  clock: 'ms-clock:',
  calendar: 'outlookcal:',
  mail: 'outlookmail:',
  maps: 'bingmaps:',
  edge: 'microsoft-edge:',
  'microsoft edge': 'microsoft-edge:',
}

let shortcuts = { at: 0, list: [] }

async function walk(dir, depth, out) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) {
      if (depth > 0) await walk(full, depth - 1, out)
    } else if (/\.lnk$/i.test(e.name) && !/uninstall|readme|help|documentation|website/i.test(e.name)) {
      out.push({ name: e.name.replace(/\.lnk$/i, ''), path: full })
    }
  }
}

/** Every program shortcut in the Start menu — i.e. what is actually installed. */
async function startMenu() {
  if (Date.now() - shortcuts.at < 60_000) return shortcuts.list
  const roots = [
    join(process.env.ProgramData ?? 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  ]
  const list = []
  for (const root of roots) await walk(root, 3, list)
  // Shortcut files miss everything installed from the Microsoft Store, which
  // has no .lnk at all. Windows' own list of what the Start menu shows covers
  // both kinds, and each entry opens through the Apps folder by its id.
  const known = new Set(list.map((s) => squash(s.name)))
  for (const app of await startApps()) {
    if (!known.has(squash(app.name))) list.push(app)
  }
  shortcuts = { at: Date.now(), list }
  return list
}

/** Every application Windows lists in Start, Store apps included. */
function startApps() {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Get-StartApps | ConvertTo-Json -Compress'],
      { timeout: 15000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve([])
        try {
          const parsed = JSON.parse(String(stdout) || '[]')
          resolve(
            (Array.isArray(parsed) ? parsed : [parsed])
              .filter((a) => a?.Name && a?.AppID && !/uninstall|readme|documentation/i.test(a.Name))
              .map((a) => ({ name: String(a.Name), path: `shell:AppsFolder\\${a.AppID}` })),
          )
        } catch {
          resolve([])
        }
      },
    )
  })
}

const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Best Start-menu match for a spoken name: exact, then prefix, then contains. */
function matchShortcut(list, wanted) {
  const w = squash(wanted)
  if (!w) return null
  const scored = list
    .map((s) => {
      const n = squash(s.name)
      const score = n === w ? 3 : n.startsWith(w) ? 2 : n.includes(w) || w.includes(n) ? 1 : 0
      return { s, score, len: n.length }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.len - b.len)
  return scored[0]?.s ?? null
}

export async function openApp(name) {
  if (!WIN) return fail('Opening applications is only available on Windows.')
  const wanted = String(name ?? '').trim().slice(0, 80)
  if (!wanted) return fail('No application was named.')

  const builtIn = BUILT_IN[squash(wanted)]
  if (builtIn) {
    const started = builtIn.endsWith(':') ? await shellOpen(builtIn) : await launch(builtIn)
    // wt.exe is not on every machine; fall through to the Start menu if absent.
    if (started) return ok(`Opened ${wanted}.`)
  }

  const hit = matchShortcut(await startMenu(), wanted)
  if (hit && (await shellOpen(hit.path))) return ok(`Opened ${hit.name}.`)
  return fail(`No installed application matches "${wanted}".`)
}

/** Names of installed applications, for "what can you open". */
export async function listApps() {
  if (!WIN) return []
  const names = new Set((await startMenu()).map((s) => s.name))
  return [...names].sort((a, b) => a.localeCompare(b))
}

/* ----------------------------------------------------------------- folders */

const FOLDERS = {
  home: () => homedir(),
  desktop: () => join(homedir(), 'Desktop'),
  documents: () => join(homedir(), 'Documents'),
  downloads: () => join(homedir(), 'Downloads'),
  pictures: () => join(homedir(), 'Pictures'),
  music: () => join(homedir(), 'Music'),
  videos: () => join(homedir(), 'Videos'),
  computer: () => 'shell:MyComputerFolder',
  'recycle bin': () => 'shell:RecycleBinFolder',
}
export const FOLDER_NAMES = Object.keys(FOLDERS)

export async function openFolder(which) {
  if (!WIN) return fail('Opening folders is only available on Windows.')
  const key = squash(String(which ?? 'home'))
  const resolve = FOLDERS[key]
  if (!resolve) return fail(`Unknown folder "${which}". Known: ${FOLDER_NAMES.join(', ')}.`)
  return (await shellOpen(resolve())) ? ok(`Opened ${key}.`) : fail(`Could not open ${key}.`)
}

/* ---------------------------------------------------------------- websites */

export async function openWebsite(url) {
  if (!WIN) return fail('Opening websites is only available on Windows.')
  const raw = String(url ?? '').trim()
  // Anything that names a scheme other than http(s) — file:, ms-settings:,
  // javascript: — is refused outright, before a bare domain gets "https://"
  // put in front of it. Otherwise "file:///C:/x" becomes a web address whose
  // host is "file", which is wrong twice over.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^https?:\/\//i.test(raw)) {
    return fail('Only http and https addresses can be opened.')
  }
  let parsed
  try {
    parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    return fail('That is not a web address.')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return fail('Only http and https addresses can be opened.')
  }
  // A real site has a dotted name. This also stops a stray word or a Windows
  // path from being handed to the browser as though it were one.
  if (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost') {
    return fail('That is not a web address.')
  }
  return (await shellOpen(parsed.href)) ? ok(`Opened ${parsed.hostname}.`) : fail('The browser did not open.')
}

/* ---------------------------------------------------------------- settings */

const SETTINGS = {
  home: '',
  display: 'display',
  sound: 'sound',
  notifications: 'notifications',
  power: 'powersleep',
  battery: 'batterysaver',
  storage: 'storagesense',
  bluetooth: 'bluetooth',
  wifi: 'network-wifi',
  network: 'network-status',
  personalization: 'personalization',
  background: 'personalization-background',
  apps: 'appsfeatures',
  accounts: 'yourinfo',
  time: 'dateandtime',
  language: 'regionlanguage',
  privacy: 'privacy',
  update: 'windowsupdate',
  about: 'about',
}
export const SETTINGS_PAGES = Object.keys(SETTINGS)

export async function openSettings(page) {
  if (!WIN) return fail('Windows settings are only available on Windows.')
  const key = squash(String(page ?? 'home')) || 'home'
  const target = SETTINGS[key]
  if (target === undefined) {
    return fail(`Unknown settings page "${page}". Known: ${SETTINGS_PAGES.join(', ')}.`)
  }
  return (await shellOpen(`ms-settings:${target}`))
    ? ok(key === 'home' ? 'Opened Settings.' : `Opened ${key} settings.`)
    : fail('Settings did not open.')
}

/* ------------------------------------------------------------------ volume */

/** Virtual-key codes for the keyboard's own volume keys. */
const VOLUME_KEYS = { mute: 173, down: 174, up: 175 }

export async function volume(direction, steps = 5) {
  if (!WIN) return fail('Volume control is only available on Windows.')
  const key = VOLUME_KEYS[direction]
  if (!key) return fail('Volume takes up, down or mute.')
  const presses = direction === 'mute' ? 1 : Math.max(1, Math.min(25, Math.round(Number(steps) || 5)))
  // The numbers are our own constants, never caller text, so there is nothing
  // here for a shell to misread.
  const script = `$s = New-Object -ComObject WScript.Shell; 1..${presses} | ForEach-Object { $s.SendKeys([char]${key}) }`
  const done = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])
  if (!done) return fail('The volume did not change.')
  return ok(direction === 'mute' ? 'Toggled mute.' : `Volume ${direction} by about ${presses * 2} percent.`)
}

/* ------------------------------------------------------------------- power */

export const POWER_ACTIONS = ['lock', 'sleep', 'restart', 'shutdown', 'cancel']

export async function power(action) {
  if (!WIN) return fail('Power control is only available on Windows.')
  switch (action) {
    case 'lock':
      return (await run('rundll32.exe', ['user32.dll,LockWorkStation']))
        ? ok('The screen is locked.')
        : fail('The screen did not lock.')
    case 'sleep':
      return (await launch('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']))
        ? ok('Going to sleep.')
        : fail('The computer did not go to sleep.')
    case 'shutdown':
    case 'restart': {
      const flag = action === 'shutdown' ? '/s' : '/r'
      const note = `JARVIS: ${action} in ${POWER_DELAY} seconds. Say or press cancel to stop it.`
      return (await run('shutdown.exe', [flag, '/t', String(POWER_DELAY), '/c', note]))
        ? ok(`The computer will ${action === 'shutdown' ? 'shut down' : 'restart'} in ${POWER_DELAY} seconds unless cancelled.`)
        : fail(`The ${action} could not be scheduled.`)
    }
    case 'cancel':
      return (await run('shutdown.exe', ['/a']))
        ? ok('The shutdown is cancelled.')
        : fail('There was no shutdown to cancel.')
    default:
      return fail(`Power takes one of: ${POWER_ACTIONS.join(', ')}.`)
  }
}

/* ------------------------------------------------------------ one dispatcher */

/** The dashboard's buttons call this over HTTP; the tools below call it too. */
export async function pcAction(kind, value, extra) {
  if (!PC_CONTROL) return fail('PC control is switched off. Set JARVIS_PC_CONTROL=1 to allow it.')
  switch (kind) {
    case 'app':
      return openApp(value)
    case 'folder':
      return openFolder(value)
    case 'website':
      return openWebsite(value)
    case 'settings':
      return openSettings(value)
    case 'volume':
      return volume(value, extra)
    case 'power':
      return power(value)
    default:
      return fail('Unknown action.')
  }
}

/* -------------------------------------------------------------- JARVIS tools */

const reply = (result) => ({
  isError: !result.ok,
  content: [{ type: 'text', text: result.message }],
})

/**
 * The same actions, as tools the model can call — so "open my downloads" and
 * "turn it down a bit" work by voice. Only built when PC control is on.
 */
export function pcServer() {
  return createSdkMcpServer({
    name: 'jarvis_pc',
    version: '1.0.0',
    instructions:
      "Controls for the user's own computer: open applications, folders, websites " +
      'and settings pages, change the volume, lock, sleep, restart or shut down.',
    alwaysLoad: true,
    tools: [
      tool(
        'open_app',
        'Open an installed application on the computer by name, e.g. "notepad", "chrome", ' +
          '"spotify", "task manager". If nothing matches, say so plainly; use list_apps to see ' +
          'what is installed.',
        { name: z.string().describe('The application name as a person would say it.') },
        async (a) => reply(await pcAction('app', a.name)),
      ),
      tool(
        'list_apps',
        'List the applications installed on the computer (from the Start menu).',
        {},
        async () => ({ content: [{ type: 'text', text: (await listApps()).join('\n') || 'None found.' }] }),
      ),
      tool(
        'open_folder',
        `Open one of the user's folders in File Explorer. One of: ${FOLDER_NAMES.join(', ')}.`,
        { folder: z.string() },
        async (a) => reply(await pcAction('folder', a.folder)),
      ),
      tool(
        'open_website',
        "Open a web address in the user's default browser, in a new tab on their screen.",
        { url: z.string().describe('An http(s) address or a bare domain.') },
        async (a) => reply(await pcAction('website', a.url)),
      ),
      tool(
        'open_settings',
        `Open a page of Windows Settings. One of: ${SETTINGS_PAGES.join(', ')}.`,
        { page: z.string().optional() },
        async (a) => reply(await pcAction('settings', a.page ?? 'home')),
      ),
      tool(
        'set_volume',
        'Turn the system volume up or down, or toggle mute. Each step is about two percent.',
        {
          direction: z.enum(['up', 'down', 'mute']),
          steps: z.number().optional().describe('How many steps; default 5.'),
        },
        async (a) => reply(await pcAction('volume', a.direction, a.steps)),
      ),
      tool(
        'power',
        'Lock the screen, put the computer to sleep, restart it or shut it down. Restart and ' +
          'shutdown happen after a thirty second warning and "cancel" calls them off. Only ' +
          'use this when the user has clearly asked for it.',
        { action: z.enum(['lock', 'sleep', 'restart', 'shutdown', 'cancel']) },
        async (a) => reply(await pcAction('power', a.action)),
      ),
    ],
  })
}
