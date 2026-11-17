/*
 * The phone face of JARVIS.
 *
 * Served by the PC's phone gateway (bridge/remote.mjs) and shown inside the
 * Android app, or any browser on the owner's private network. Everything it
 * does goes through that gateway with this phone's pairing token; the phone
 * holds no logic of its own that the PC trusts.
 *
 * Inside the Android app a small native helper is available as
 * `window.Android`: it listens and speaks with the phone's own speech engines
 * and hands downloads to the system. In a plain browser those fall back to
 * what the browser offers, or are simply absent.
 */

'use strict'

const $ = (sel, root = document) => root.querySelector(sel)
const el = (tag, cls, text) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text != null) node.textContent = text
  return node
}
const native = window.Android ?? null

const TOKEN_KEY = 'jarvis.token'
let token = null
try {
  token = localStorage.getItem(TOKEN_KEY)
} catch {
  /* storage blocked: pair each time */
}

/* ------------------------------------------------------------------ toast */

let toastTimer = 0
function toast(message, bad = false) {
  const box = $('#toast')
  box.textContent = message
  box.className = bad ? 'toast bad' : 'toast'
  box.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (box.hidden = true), bad ? 5000 : 2600)
}

/* -------------------------------------------------------------------- api */

function unpair() {
  token = null
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    /* nothing stored */
  }
  socket?.close()
  $('#main').hidden = true
  $('#pair').hidden = false
}

async function api(path, options = {}) {
  let res
  try {
    res = await fetch(path, {
      ...options,
      headers: { ...(options.headers ?? {}), authorization: `Bearer ${token}` },
    })
  } catch {
    return { ok: false, message: 'The PC did not answer. Is it on, with JARVIS running?' }
  }
  if (res.status === 401) {
    unpair()
    return { ok: false, message: 'This phone is no longer paired.' }
  }
  try {
    return await res.json()
  } catch {
    return { ok: false, message: 'The PC sent something unreadable.' }
  }
}

const post = (path, body) =>
  api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/* ---------------------------------------------------------------- pairing */

$('#pair-code').addEventListener('input', (e) => {
  const digits = e.target.value.replace(/\D/g, '').slice(0, 8)
  e.target.value = digits.length > 4 ? `${digits.slice(0, 4)} ${digits.slice(4)}` : digits
})

$('#pair-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  const code = $('#pair-code').value.replace(/\D/g, '')
  if (code.length !== 8) return ($('#pair-error').textContent = 'The code is eight digits.')
  $('#pair-error').textContent = ''
  let body
  try {
    const res = await fetch('/api/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, name: deviceName() }),
    })
    body = await res.json()
  } catch {
    body = { ok: false, message: 'The PC did not answer.' }
  }
  if (!body.ok) return ($('#pair-error').textContent = body.message ?? 'That did not work.')
  token = body.token
  try {
    localStorage.setItem(TOKEN_KEY, token)
  } catch {
    /* works for this visit only */
  }
  $('#pair-code').value = ''
  start()
})

function deviceName() {
  const m = /Android [\d.]+; ([^;)]+)/.exec(navigator.userAgent)
  return m ? m[1].trim() : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : 'Browser'
}

/* ------------------------------------------------------------------- tabs */

const views = { chat: $('#v-chat'), status: $('#v-status'), files: $('#v-files'), control: $('#v-control') }
let currentView = 'chat'

function show(view) {
  currentView = view
  for (const [name, node] of Object.entries(views)) node.hidden = name !== view
  for (const b of $('#tabs').children) b.classList.toggle('on', b.dataset.view === view)
  if (view === 'files' && !filesLoaded) openFolder('')
  if (view === 'control') loadControl()
  if (view === 'status') loadStatus()
}
$('#tabs').addEventListener('click', (e) => {
  const view = e.target.dataset?.view
  if (view) show(view)
})

/* ------------------------------------------------------------------ sheet */

function openSheet(title, body) {
  $('#sheet-title').textContent = title
  const host = $('#sheet-body')
  host.replaceChildren(body)
  host.scrollTop = 0
  $('#sheet').hidden = false
}
const closeSheet = () => ($('#sheet').hidden = true)
$('#sheet-close').addEventListener('click', closeSheet)
$('#sheet').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) closeSheet()
})

/* The Android back button, passed in by the app: close what is on top first. */
window.jarvisBack = () => {
  if (!$('#sheet').hidden) return closeSheet(), true
  if (currentView === 'files' && folder.path) return openFolder(folder.parent ?? ''), true
  if (currentView !== 'chat') return show('chat'), true
  return false
}

/* --------------------------------------------------------------- sanitise */

/**
 * A written answer arrives as markup the model composed. Before it goes on
 * screen it is rebuilt from a short list of harmless tags, with every
 * attribute dropped except a web link's address. Nothing scripted survives.
 */
const TAGS = new Set([
  'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'SMALL', 'SUB', 'SUP', 'H1', 'H2', 'H3', 'H4', 'H5', 'UL', 'OL',
  'LI', 'PRE', 'CODE', 'BLOCKQUOTE', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'HR', 'DIV', 'SPAN', 'A', 'DL',
  'DT', 'DD',
])
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'LINK', 'META', 'FORM', 'INPUT', 'BUTTON', 'SVG', 'VIDEO', 'AUDIO', 'IMG'])

function cleanInto(target, source) {
  for (const node of source.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      target.append(node.textContent)
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if (DROP.has(node.tagName)) continue
      if (!TAGS.has(node.tagName)) {
        cleanInto(target, node)
        continue
      }
      const tag = /^H[12]$/.test(node.tagName) ? 'h3' : node.tagName.toLowerCase()
      const copy = document.createElement(tag)
      if (tag === 'a') {
        const href = node.getAttribute('href') ?? ''
        if (/^https?:\/\//i.test(href)) {
          copy.href = href
          copy.target = '_blank'
          copy.rel = 'noopener noreferrer'
        }
      }
      cleanInto(copy, node)
      target.append(copy)
    }
  }
}

function safeMarkup(html) {
  const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html')
  const out = el('div')
  cleanInto(out, doc.body)
  return out
}

/* ------------------------------------------------------------------ voice */

let speaking = false

/*
 * George: the PC makes the speech (bridge/voice.mjs) and sends it as raw
 * samples, a sentence at a time, played here in order. If the PC's voice is
 * not ready or a sentence fails, the phone's own voice says the rest.
 */
const GEORGE_KEY = 'jarvis.george'
let georgeWanted = true
try {
  georgeWanted = localStorage.getItem(GEORGE_KEY) !== '0'
} catch {
  /* default on */
}
let georgeReady = false
let audio = null // AudioContext, made on a tap so the phone lets it play
let speechRun = 0
let playing = [] // AudioBufferSourceNodes still queued

function unlockAudio() {
  const Ctx = window.AudioContext ?? window.webkitAudioContext
  if (!Ctx) return
  if (!audio) audio = new Ctx()
  if (audio.state === 'suspended') audio.resume().catch(() => {})
}
document.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true })

async function checkGeorge() {
  const s = await api('/api/voice/status')
  georgeReady = Boolean(s?.ready)
  const note = $('#george-state')
  if (note) {
    note.textContent = s?.ready
      ? 'Ready.'
      : s?.loading
        ? 'Loading on the PC — the first time takes a few minutes. The phone voice speaks meanwhile.'
        : s?.error
          ? `Not available on the PC: ${s.error}. The phone voice speaks instead.`
          : 'Not loaded on the PC yet.'
  }
  return georgeReady
}

const sentences = (text) =>
  String(text)
    .replace(/\s+/g, ' ')
    .match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g)
    ?.map((s) => s.trim())
    .filter(Boolean) ?? []

async function sayWithGeorge(text, run) {
  let at = 0
  const parts = sentences(text)
  for (let i = 0; i < parts.length; i++) {
    if (run !== speechRun) return
    let res
    try {
      res = await fetch('/api/voice', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ text: parts[i] }),
      })
    } catch {
      res = null
    }
    if (run !== speechRun) return
    if (!res?.ok || !audio) {
      // The rest in the phone's own voice.
      georgeReady = false
      return phoneSpeak(parts.slice(i).join(' '))
    }
    const rate = Number(res.headers.get('x-sample-rate')) || 24000
    const samples = new Float32Array(await res.arrayBuffer())
    if (run !== speechRun || !samples.length) continue
    const buf = audio.createBuffer(1, samples.length, rate)
    buf.copyToChannel(samples, 0)
    const src = audio.createBufferSource()
    src.buffer = buf
    src.connect(audio.destination)
    at = Math.max(at, audio.currentTime + 0.02)
    src.start(at)
    at += buf.duration + 0.08
    playing.push(src)
    src.onended = () => {
      playing = playing.filter((p) => p !== src)
      if (!playing.length && run === speechRun) speaking = false
    }
  }
}

function phoneSpeak(said) {
  if (native?.speak) {
    native.speak(said)
  } else if ('speechSynthesis' in window) {
    const u = new SpeechSynthesisUtterance(said)
    u.lang = 'en-GB'
    speechSynthesis.cancel()
    speechSynthesis.speak(u)
  }
}

function speak(text) {
  const said = String(text ?? '').trim()
  if (!said) return
  const run = ++speechRun
  speaking = true
  if (georgeWanted && georgeReady && audio) return void sayWithGeorge(said, run)
  if (georgeWanted && !georgeReady) void checkGeorge()
  if (native?.speak) {
    native.speak(said)
  } else if ('speechSynthesis' in window) {
    const u = new SpeechSynthesisUtterance(said)
    u.lang = 'en-GB'
    speechSynthesis.cancel()
    speechSynthesis.speak(u)
  }
  speaking = true
}

function hush() {
  if (!speaking) return
  speaking = false
  speechRun++
  for (const p of playing) {
    try {
      p.stop()
    } catch {
      /* already over */
    }
  }
  playing = []
  if (native?.stopSpeaking) native.stopSpeaking()
  else if ('speechSynthesis' in window) speechSynthesis.cancel()
}

/** Called by the Android app with what it heard. */
window.jarvisHeard = (text) => {
  $('#mic').dataset.live = '0'
  const heard = String(text ?? '').trim()
  if (heard) ask(heard, false)
}
window.jarvisListenEnded = () => ($('#mic').dataset.live = '0')

$('#mic').addEventListener('click', () => {
  hush()
  if (native?.listen) {
    $('#mic').dataset.live = '1'
    return native.listen()
  }
  const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition
  // A browser only lends the microphone to a secure (https) page.
  if (!window.isSecureContext) {
    return toast('Talking needs the secure address: set JARVIS_REMOTE_HTTPS=1 on the PC. You can type meanwhile.', true)
  }
  if (!Recognition) return toast('This browser cannot listen. You can type instead.', true)
  const rec = new Recognition()
  rec.lang = 'en-GB'
  rec.onresult = (e) => window.jarvisHeard(e.results[0][0].transcript)
  rec.onend = window.jarvisListenEnded
  rec.onerror = (e) => {
    window.jarvisListenEnded()
    // Most often the microphone permission, or Siri & Dictation being off on an iPhone.
    if (e?.error === 'not-allowed' || e?.error === 'service-not-allowed') {
      toast('The phone would not lend the microphone. Allow it for this page, and on iPhone turn on Dictation (Settings → General → Keyboard).', true)
    }
  }
  $('#mic').dataset.live = '1'
  try {
    rec.start()
  } catch {
    window.jarvisListenEnded()
    toast('Listening could not start. You can type instead.', true)
  }
})

/* ------------------------------------------------------------------- chat */

let socket = null
let socketReady = false
let askSeq = 0
let current = null // { id, node, text, tools, spoken }
let retry = 0

function setLink(on, label) {
  $('#link').dataset.on = on ? '1' : '0'
  $('#link span').textContent = label ?? (on ? 'Connected' : 'Offline')
}

function setBusy(busy, label) {
  $('#reactor').dataset.busy = busy ? '1' : '0'
  $('#state').dataset.busy = busy ? '1' : '0'
  $('#state').textContent = label ?? (busy ? 'Processing' : 'Online')
}

function addTurn(cls, text) {
  const node = el('div', `turn ${cls}`, text)
  const log = $('#log')
  log.append(node)
  while (log.children.length > 60) log.firstChild.remove()
  log.scrollTop = log.scrollHeight
  return node
}

function connect() {
  if (!token) return
  socketReady = false
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
  socket = ws

  ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token })))

  ws.addEventListener('message', (e) => {
    let msg
    try {
      msg = JSON.parse(e.data)
    } catch {
      return
    }
    if (msg.type === 'ready') {
      socketReady = true
      retry = 0
      return setLink(true)
    }
    if (msg.type === 'blade' && msg.blade) return showBlade(msg.blade)
    if (msg.type === 'remind' && typeof msg.say === 'string') {
      // A reminder or timer from the PC: shown, and said unless he is mid-answer.
      addTurn('him', msg.say)
      toast(msg.say)
      if (!current) speak(msg.say)
      return
    }
    if (!current || (msg.ask && msg.ask !== current.id)) return

    if (msg.type === 'text') {
      current.text += msg.delta ?? ''
      current.body.textContent = current.text
      $('#log').scrollTop = $('#log').scrollHeight
      setBusy(true, 'Responding')
    } else if (msg.type === 'tool' && msg.name) {
      const name = String(msg.name).replace(/^mcp__/, '').replace(/^jarvis_?[a-z]*__/, '').replace(/[_-]+/g, ' ')
      current.tool.textContent = `accessing ${name}`
      setBusy(true, 'Accessing systems')
    } else if (msg.type === 'done') {
      const text = (current.text || msg.text || '').trim()
      current.body.textContent = text || 'Done.'
      current.tool.remove()
      if (current.spoken) speak(text)
      current = null
      setBusy(false)
    } else if (msg.type === 'error') {
      current.node.classList.add('fail')
      current.body.textContent = msg.message ?? 'Something went wrong on the PC.'
      current.tool.remove()
      current = null
      setBusy(false)
    }
  })

  ws.addEventListener('close', (e) => {
    if (socket !== ws) return
    socketReady = false
    setLink(false)
    if (current) {
      current.node.classList.add('fail')
      current.body.textContent = 'The connection dropped before he finished.'
      current.tool.remove()
      current = null
      setBusy(false)
    }
    if (e.code === 4401) return unpair()
    if (token) setTimeout(connect, Math.min(15000, 1000 * 2 ** retry++))
  })
}

function ask(text, typed) {
  const said = text.trim()
  if (!said) return
  hush()
  if (!socketReady) return toast('Not connected to the PC yet.', true)
  if (current) {
    // A new question replaces the one in flight, as on the PC.
    socket.send(JSON.stringify({ type: 'interrupt' }))
    current.tool.remove()
    current = null
  }
  addTurn('you', said)
  const node = addTurn('him', '')
  const tool = el('span', 'tool', 'thinking')
  const body = el('span')
  node.append(tool, body)
  const id = `p${++askSeq}`
  // A typed question may get a full written answer; a spoken one is read back.
  current = { id, node, tool, body, text: '', spoken: !typed }
  socket.send(JSON.stringify({ type: 'ask', text: said, id, typed }))
  setBusy(true)
}

$('#ask-form').addEventListener('submit', (e) => {
  e.preventDefault()
  const box = $('#ask')
  const text = box.value
  box.value = ''
  ask(text, true)
})

/** Something JARVIS chose to show: a written answer, a picture, a page. */
function showBlade(blade) {
  let body
  if (blade.kind === 'markup') {
    body = safeMarkup(blade.html)
  } else if (blade.url && /^https?:\/\//i.test(blade.url) && !/^https?:\/\/(127\.|localhost)/i.test(blade.url)) {
    body = el('div', 'actions')
    body.append(el('p', 'info', blade.url))
    const open = el('button', 'btn primary', 'Open in browser')
    open.addEventListener('click', () => window.open(blade.url, '_blank', 'noopener'))
    body.append(open)
  } else {
    body = el('p', 'info', 'He put this on the PC screen. It cannot be shown on the phone.')
  }
  const title = blade.title || 'From JARVIS'
  openSheet(title, body)
  // Keep a way back to it in the conversation.
  if (current) {
    const again = el('button', 'btn open-blade', `Open: ${title}`.slice(0, 40))
    again.addEventListener('click', () => openSheet(title, body))
    current.node.append(el('br'), again)
  }
}

/* ----------------------------------------------------------------- gauges */

async function pollSystem() {
  if (!token || document.hidden) return
  const s = await api('/api/system')
  const host = $('#gauges')
  if (!s || s.ok === false) return host.replaceChildren()
  const item = (label, value, unit = '%') => {
    const span = el('span', null, `${label} `)
    span.append(el('b', null, value == null ? '—' : `${Math.round(value)}${unit}`))
    return span
  }
  const items = [item('CPU', s.cpu), item('RAM', s.mem), item('Disk', s.disk)]
  if (s.temp?.cpu != null) items.push(item('Temp', s.temp.cpu, '°C'))
  host.replaceChildren(...items)
  if (currentView === 'status') drawMeters(s)
}

/* ------------------------------------------------------------------ files */

let filesLoaded = false
let folder = { path: '', parent: null }

const size = (n) => {
  if (n == null) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(2)} GB`
}

function crumbs(path) {
  const host = $('#crumbs')
  host.replaceChildren()
  const add = (label, target) => {
    const b = el('button', null, label)
    b.type = 'button'
    b.addEventListener('click', () => openFolder(target))
    host.append(b)
  }
  add('This PC', '')
  if (path) {
    const parts = path.split('\\').filter(Boolean)
    let built = ''
    for (const part of parts) {
      built = built ? `${built}\\${part}` : `${part}\\`
      add(part, built)
    }
  }
  host.scrollLeft = host.scrollWidth
}

async function openFolder(path) {
  filesLoaded = true
  const host = $('#files')
  host.replaceChildren(el('div', 'empty', 'Opening…'))
  const res = await api(`/api/fs/list?path=${encodeURIComponent(path)}`)
  if (!res.ok) {
    host.replaceChildren(el('div', 'empty', res.message ?? 'That folder could not be opened.'))
    return
  }
  folder = { path: res.path, parent: res.parent }
  crumbs(res.path)
  $('#up-btn').disabled = $('#mk-btn').disabled = !res.path
  host.replaceChildren()
  if (!res.entries.length) host.append(el('div', 'empty', 'This folder is empty.'))
  for (const entry of res.entries) {
    const row = el('button', 'row')
    row.type = 'button'
    row.append(
      el('span', entry.dir ? 'glyph' : 'glyph file', entry.dir ? '▸' : '·'),
      el('span', 'name', entry.name),
      el('span', 'meta', entry.dir ? '' : size(entry.size)),
    )
    row.addEventListener('click', () => (entry.dir ? openFolder(entry.path) : fileSheet(entry)))
    host.append(row)
  }
  host.scrollTop = 0
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i
const TEXT = /\.(txt|md|log|csv|json|js|mjs|ts|tsx|py|java|c|cpp|h|cs|html|css|xml|yml|yaml|ini|cfg|bat|cmd|ps1|sh)$/i

async function ticket(path) {
  const res = await post('/api/fs/ticket', { path })
  if (!res.ok) toast(res.message ?? 'That file could not be read.', true)
  return res.ok ? res.url : null
}

function fileSheet(entry) {
  const body = el('div', 'actions')
  const when = entry.modified ? ` · changed ${new Date(entry.modified).toLocaleDateString()}` : ''
  body.append(el('p', 'info', `${entry.path}\n${size(entry.size)}${when}`))

  const download = el('button', 'btn primary', 'Download to phone')
  download.addEventListener('click', async () => {
    const url = await ticket(entry.path)
    if (!url) return
    if (native?.download) native.download(new URL(url, location.href).href, entry.name)
    else location.href = url
    toast('Download started.')
    closeSheet()
  })
  body.append(download)

  if (IMAGE.test(entry.name) || (TEXT.test(entry.name) && (entry.size ?? 0) < 400_000)) {
    const view = el('button', 'btn', 'View')
    view.addEventListener('click', async () => {
      const url = await ticket(entry.path)
      if (!url) return
      if (IMAGE.test(entry.name)) {
        const img = el('img')
        img.alt = entry.name
        img.src = `${url}?inline=1`
        return openSheet(entry.name, img)
      }
      const text = await fetch(url).then((r) => r.text()).catch(() => null)
      openSheet(entry.name, el('div', 'plain', text ?? 'It could not be read.'))
    })
    body.append(view)
  }
  openSheet(entry.name, body)
}

$('#up-btn').addEventListener('click', () => $('#up-input').click())
$('#up-input').addEventListener('change', async (e) => {
  const files = [...e.target.files]
  e.target.value = ''
  if (!files.length || !folder.path) return
  let sent = 0
  for (const file of files) {
    toast(`Sending ${file.name}…`)
    const res = await api(`/api/fs/upload?dir=${encodeURIComponent(folder.path)}&name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: file,
    })
    if (res.ok) sent++
    else toast(res.message ?? `${file.name} could not be sent.`, true)
  }
  if (sent) toast(sent === 1 ? 'Saved to the PC.' : `${sent} files saved to the PC.`)
  openFolder(folder.path)
})

$('#mk-btn').addEventListener('click', async () => {
  const name = prompt('Name for the new folder')
  if (!name || !folder.path) return
  const res = await post('/api/fs/mkdir', { dir: folder.path, name })
  if (!res.ok) toast(res.message ?? 'That folder could not be created.', true)
  openFolder(folder.path)
})

/* ---------------------------------------------------------------- control */

async function pc(kind, value, extra, quiet) {
  const res = await post('/api/pc', { kind, value, extra })
  if (!quiet || !res.ok) toast(res.message ?? (res.ok ? 'Done.' : 'That did not work.'), !res.ok)
  return res
}

const TILES = [
  { label: 'Volume +', run: () => pc('volume', 'up', 5) },
  { label: 'Volume −', run: () => pc('volume', 'down', 5) },
  { label: 'Mute', run: () => pc('volume', 'mute') },
  { label: 'Lock', run: () => pc('power', 'lock') },
  { label: 'Sleep', confirm: true, run: () => pc('power', 'sleep') },
  { label: 'Cancel shutdown', run: () => pc('power', 'cancel') },
  { label: 'Restart', confirm: true, run: () => pc('power', 'restart') },
  { label: 'Shut down', confirm: true, run: () => pc('power', 'shutdown') },
  { label: 'Close all windows', confirm: true, run: () => pc('window', 'all', 'close').then(loadWindows) },
]

function buildTiles() {
  const host = $('#tiles')
  host.replaceChildren()
  for (const t of TILES) {
    const b = el('button', 'tile', t.label)
    b.type = 'button'
    let timer = 0
    b.addEventListener('click', () => {
      // The ones that end a session or close work take a second tap.
      if (t.confirm && b.dataset.armed !== '1') {
        b.dataset.armed = '1'
        b.textContent = 'Tap again'
        timer = setTimeout(() => {
          b.dataset.armed = '0'
          b.textContent = t.label
        }, 4000)
        return
      }
      clearTimeout(timer)
      b.dataset.armed = '0'
      b.textContent = t.label
      t.run()
    })
    host.append(b)
  }
}

async function loadWindows() {
  const host = $('#windows')
  const res = await api('/api/windows')
  host.replaceChildren()
  const list = res.windows ?? []
  if (!list.length) return host.append(el('div', 'empty', 'Nothing is open.'))
  for (const w of list) {
    const row = el('button', 'row')
    row.type = 'button'
    row.append(el('span', 'glyph', '×'), el('span', 'name', w.title), el('span', 'meta', 'close'))
    row.addEventListener('click', async () => {
      // By its program where that is unambiguous, otherwise by its title.
      await pc('window', w.proc === 'ApplicationFrameHost' ? w.title : w.proc, 'close', true)
      setTimeout(loadWindows, 900)
    })
    host.append(row)
  }
}
$('#win-refresh').addEventListener('click', loadWindows)

let apps = null
function drawApps() {
  const host = $('#apps')
  const q = $('#app-search').value.trim().toLowerCase()
  host.replaceChildren()
  const shown = (apps ?? []).filter((a) => !q || a.name.toLowerCase().includes(q))
  if (apps && !shown.length) return host.append(el('div', 'empty', 'Nothing matches.'))
  for (const a of shown.slice(0, 200)) {
    const b = el('button', 'app')
    b.type = 'button'
    const ic = el('span', 'ic', a.name.charAt(0).toUpperCase())
    b.append(ic, el('span', null, a.name))
    b.addEventListener('click', () => pc('app', a.name))
    host.append(b)
    if (a.icon) loadIcon(ic, a.icon)
  }
}

/** Icons need the token, so they are fetched rather than linked. */
const iconCache = new Map()
async function loadIcon(host, id) {
  let url = iconCache.get(id)
  if (!url) {
    try {
      const res = await fetch(`/api/appicon?id=${id}`, { headers: { authorization: `Bearer ${token}` } })
      if (!res.ok) return
      url = URL.createObjectURL(await res.blob())
      iconCache.set(id, url)
    } catch {
      return
    }
  }
  const img = el('img')
  img.alt = ''
  img.src = url
  host.replaceChildren(img)
}
$('#app-search').addEventListener('input', drawApps)

async function loadControl() {
  loadWindows()
  if (apps) return
  $('#apps').replaceChildren(el('div', 'empty', 'Reading what is installed…'))
  const res = await api('/api/apps')
  apps = res.apps ?? []
  drawApps()
}

/* ----------------------------------------------------------------- status */

const mb = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${n} MB`)
const level = (v, warn, bad) => (v == null ? '' : v >= bad ? 'bad' : v >= warn ? 'warn' : '')

function meter(label, text, pct, lvl) {
  const box = el('div', 'meter')
  box.append(el('small', null, label), el('b', null, text), el('i'))
  box.style.setProperty('--p', `${Math.max(0, Math.min(100, pct ?? 0))}%`)
  if (lvl) box.dataset.level = lvl
  return box
}

function drawMeters(s) {
  const pct = (v) => (v == null ? '—' : `${Math.round(v)}%`)
  const deg = (v) => (v == null ? '—' : `${Math.round(v)}°C`)
  const up = s.uptime ? `${Math.floor(s.uptime / 86400)}d ${Math.floor((s.uptime % 86400) / 3600)}h` : '—'
  const items = [
    meter('CPU', pct(s.cpu), s.cpu, level(s.cpu, 75, 92)),
    meter('Memory', pct(s.mem), s.mem, level(s.mem, 80, 92)),
    meter('Disk', pct(s.disk), s.disk, level(s.disk, 85, 95)),
    meter('CPU temp', deg(s.temp?.cpu), s.temp?.cpu, level(s.temp?.cpu, 80, 90)),
    meter('GPU temp', deg(s.temp?.gpu), s.temp?.gpu, level(s.temp?.gpu, 80, 90)),
    meter('Free RAM', s.memFree != null ? mb(s.memFree) : '—', s.memTotal ? (100 * s.memFree) / s.memTotal : 0),
  ]
  if (s.net) {
    // Bytes per second from the PC.
    const rate = (v) =>
      v == null ? '—' : v >= 1048576 ? `${(v / 1048576).toFixed(1)} MB/s` : v >= 1024 ? `${Math.round(v / 1024)} KB/s` : `${v} B/s`
    items.push(meter('Download', rate(s.net.down), 0), meter('Upload', rate(s.net.up), 0))
  }
  items.push(meter('Up for', up, 0))
  $('#meters').replaceChildren(...items)
  drawProcs(s.procs ?? [])
}

function drawProcs(list) {
  const host = $('#procs')
  host.replaceChildren()
  if (!list.length) return host.append(el('div', 'empty', 'Reading processes…'))
  for (const p of list.slice(0, 8)) {
    const row = el('div', 'row')
    const share = p.cpu != null ? `${Math.round(p.cpu)}% · ` : ''
    row.append(el('span', 'glyph', '◆'), el('span', 'name', p.name ?? p.image ?? '?'), el('span', 'meta', `${share}${p.mb != null ? mb(p.mb) : ''}`))
    host.append(row)
  }
}

async function allProcs() {
  const body = el('div')
  const bar = el('div', 'procs-filter')
  const search = el('input', 'search')
  search.type = 'search'
  search.placeholder = 'Search processes'
  search.style.marginBottom = '0'
  const bgLabel = el('label', 'switch')
  const bg = el('input')
  bg.type = 'checkbox'
  bgLabel.append(bg, el('span', null, 'Windows'))
  bar.append(search, bgLabel)
  const list = el('div')
  body.append(bar, list)
  openSheet('All processes', body)
  list.append(el('div', 'empty', 'Reading every process…'))
  const res = await api('/api/processes')
  const all = res.processes ?? []
  const draw = () => {
    const q = search.value.trim().toLowerCase()
    const shown = all.filter((p) => (bg.checked || !p.background) && (!q || `${p.name} ${p.image}`.toLowerCase().includes(q)))
    list.replaceChildren()
    if (!shown.length) return list.append(el('div', 'empty', 'Nothing matches.'))
    for (const p of shown) {
      const row = el('div', 'row')
      row.append(
        el('span', 'glyph', String(p.count)),
        el('span', 'name', p.name),
        el('span', 'meta', mb(p.mb)),
      )
      list.append(row)
    }
  }
  search.addEventListener('input', draw)
  bg.addEventListener('change', draw)
  draw()
}
$('#proc-all').addEventListener('click', allProcs)

async function nowPlaying() {
  const res = await post('/api/media', { action: 'now_playing' })
  $('#np-text').textContent = res.message ?? (res.ok ? '—' : 'Media control is not available.')
}
$('#np-refresh').addEventListener('click', nowPlaying)
for (const b of document.querySelectorAll('[data-media]')) {
  b.addEventListener('click', async () => {
    const res = await post('/api/media', { action: b.dataset.media })
    if (!res.ok) toast(res.message ?? 'That did not work.', true)
    else $('#np-text').textContent = res.message
    setTimeout(nowPlaying, 1200)
  })
}

const WX_KEY = 'jarvis.weather'
async function loadWeather() {
  const place = $('#wx-place').value.trim()
  try {
    localStorage.setItem(WX_KEY, place)
  } catch {
    /* fine */
  }
  $('#wx').textContent = 'Asking the weather service…'
  const res = await api(`/api/weather?place=${encodeURIComponent(place)}`)
  $('#wx').textContent = res.ok ? res.report : (res.message ?? 'The weather could not be read.')
}
$('#wx-form').addEventListener('submit', (e) => {
  e.preventDefault()
  loadWeather()
})
$('#wx-refresh').addEventListener('click', loadWeather)
try {
  $('#wx-place').value = localStorage.getItem(WX_KEY) ?? ''
} catch {
  /* empty */
}

async function runDiagnosis() {
  const body = el('div', 'diag')
  body.append(el('div', 'empty', 'Checking disks, memory, network, security, updates and crashes… this takes a few seconds.'))
  openSheet('Diagnosis', body)
  const r = await api('/api/diagnose')
  if (!r.ok) return body.replaceChildren(el('div', 'empty', r.message ?? 'The diagnosis could not run.'))
  body.replaceChildren(
    el('p', 'head', r.headline),
    el('p', 'hint', `${r.counts.ok} fine · ${r.counts.warn} to look at · ${r.counts.bad} problems · ${r.counts.unavailable} unavailable`),
  )
  for (const c of r.checks) {
    const box = el('div', 'chk')
    box.dataset.s = c.status
    box.append(el('b', null, c.title), el('span', null, c.detail ? `${c.summary} — ${c.detail}` : c.summary))
    body.append(box)
  }
}
$('#diag-btn').addEventListener('click', runDiagnosis)

/* World clocks: this phone's own, then the ones chosen, kept on the phone. */
const ZONES = (window.JARVIS_ZONES ?? []).filter(([, , zone]) => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone })
    return true
  } catch {
    return false
  }
})
const CLOCK_KEY = 'jarvis.clocks'
let clocks = ['London|Europe/London', 'New York|America/New_York', 'Tokyo|Asia/Tokyo']
try {
  const saved = JSON.parse(localStorage.getItem(CLOCK_KEY) ?? 'null')
  if (Array.isArray(saved)) clocks = saved
} catch {
  /* defaults */
}
const saveClocks = () => {
  try {
    localStorage.setItem(CLOCK_KEY, JSON.stringify(clocks))
  } catch {
    /* this visit only */
  }
}

function drawClocks() {
  const host = $('#clocks')
  const now = new Date()
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone
  const card = (label, zone, removable) => {
    const box = el('div', removable ? 'clock' : 'clock here')
    const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(now)
    const day = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', day: 'numeric', month: 'short' }).format(now)
    box.append(el('small', null, label), el('b', null, time), el('span', null, day))
    if (removable) {
      const x = el('button', null, '×')
      x.type = 'button'
      x.setAttribute('aria-label', `Remove ${label}`)
      x.addEventListener('click', () => {
        clocks = clocks.filter((c) => c !== `${label}|${zone}`)
        saveClocks()
        drawClocks()
      })
      box.append(x)
    }
    return box
  }
  const cards = [card('Current time', here, false)]
  for (const c of clocks) {
    const [label, zone] = c.split('|')
    try {
      cards.push(card(label, zone, true))
    } catch {
      /* a zone this phone does not know */
    }
  }
  host.replaceChildren(...cards)
}

$('#tz-search').addEventListener('input', () => {
  const q = $('#tz-search').value.trim().toLowerCase()
  const host = $('#tz-results')
  host.replaceChildren()
  if (!q) return
  const hits = ZONES.filter(([country, city]) => `${country} ${city}`.toLowerCase().includes(q)).slice(0, 12)
  if (!hits.length) return host.append(el('div', 'empty', 'No country or city by that name.'))
  for (const [country, city, zone] of hits) {
    const row = el('button', 'row')
    row.type = 'button'
    const time = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' }).format(new Date())
    row.append(el('span', 'glyph', '+'), el('span', 'name', `${city}, ${country}`), el('span', 'meta', time))
    row.addEventListener('click', () => {
      const key = `${city}|${zone}`
      if (!clocks.includes(key)) clocks.push(key)
      saveClocks()
      $('#tz-search').value = ''
      host.replaceChildren()
      drawClocks()
    })
    host.append(row)
  }
})

$('#george').checked = georgeWanted
$('#george').addEventListener('change', (e) => {
  georgeWanted = e.target.checked
  try {
    localStorage.setItem(GEORGE_KEY, georgeWanted ? '1' : '0')
  } catch {
    /* this visit only */
  }
  if (georgeWanted) {
    unlockAudio()
    checkGeorge()
  }
})

let statusLoaded = false
function loadStatus() {
  drawClocks()
  pollSystem()
  checkGeorge()
  if (statusLoaded) return
  statusLoaded = true
  nowPlaying()
  loadWeather()
}
setInterval(() => {
  if (currentView === 'status' && !document.hidden) drawClocks()
}, 15000)

/* ------------------------------------------------------------------ start */

async function start() {
  if (!token) {
    $('#main').hidden = true
    $('#pair').hidden = false
    return
  }
  $('#pair').hidden = true
  $('#main').hidden = false
  setLink(false, 'Connecting')
  const hello = await api('/api/hello')
  if (!token) return // unpaired by the 401 above
  if (!hello.ok) setLink(false, 'PC unreachable')
  if (!$('#log').children.length) addTurn('note', 'Type, or tap the microphone and speak.')
  buildTiles()
  connect()
  pollSystem()
  if (georgeWanted) checkGeorge()
}

setInterval(pollSystem, 5000)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && token && (!socket || socket.readyState > 1)) connect()
})

start()
