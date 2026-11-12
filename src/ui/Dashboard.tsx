import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useStore, type Phase } from '../store'
import { BACKEND, profile } from '../config'
import { formatRate, useSystem, type SystemStats } from '../lib/system'
import { actions, toggleDiagnostics } from '../lib/actions'
import { pc } from '../lib/pc'
import { DecodeText } from './DecodeText'
import { Suggestions } from './Suggestions'
import { LAND_PATH, MAP_H, MAP_W, localPlace, project, type Place } from './worldmap'
import './dashboard.css'
import './dashboard-shell.css'

/**
 * The dashboard: the frame of panels around the reactor.
 *
 * Nothing on it is set dressing. The status line is the conversation's real
 * phase, the gauges are this machine's real load (measured by the bridge),
 * the clock and the map follow the system time zone, the voice panel is the
 * live transcript, and each button does a real thing. A reading that cannot be
 * taken shows a dash rather than a plausible number.
 *
 * It is deliberately split into small components that each subscribe to only
 * what they draw. The clock ticks once a second and the microphone level
 * changes every frame; neither should re-render six panels to move one glyph.
 */

/* ----------------------------------------------------------------- wording */

const STATUS: Record<Phase, string> = {
  offline: 'Offline',
  boot: 'Initialising',
  dormant: 'Online',
  waking: 'Online',
  listening: 'Listening',
  thinking: 'Processing',
  tooling: 'Accessing systems',
  speaking: 'Responding',
}

/** The line under the waveform. At rest it is the signature; busy, the state. */
const TAGLINE: Record<Phase, string> = {
  offline: '',
  boot: '',
  dormant: 'I am J.A.R.V.I.S.',
  waking: 'At your service',
  listening: 'Listening',
  thinking: 'Processing',
  tooling: 'Accessing systems',
  speaking: 'Responding',
}

const isBusy = (p: Phase) => p === 'thinking' || p === 'tooling' || p === 'speaking'

/* ------------------------------------------------------------------- clock */

function useNow(everyMs: number): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), everyMs)
    return () => clearInterval(id)
  }, [everyMs])
  return now
}

/** "10:30" and "AM", kept apart so the meridiem can be set smaller. */
function clockParts(now: Date): [string, string] {
  const text = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const [time, meridiem = ''] = text.split(' ')
  return [time, meridiem]
}

/* ------------------------------------------------------------------- icons */

type IconName =
  | 'files'
  | 'browser'
  | 'settings'
  | 'power'
  | 'mic'
  | 'link'
  | 'download'
  | 'note'
  | 'calc'
  | 'tasks'
  | 'lock'
  | 'sleep'
  | 'restart'
  | 'full'
  | 'send'
  | 'pulse'

function Icon({ name }: { name: IconName }) {
  return (
    <svg className="ico" viewBox="0 0 24 24" aria-hidden="true">
      {name === 'download' && <path d="M12 3v11.5M7 10l5 5 5-5M3.5 16.5v4h17v-4" />}
      {name === 'note' && <path d="M6 2.8h8.5l4 4v14.4H6zM14 2.8v4.4h4.4M9 11.5h6.5M9 15h6.5" />}
      {name === 'calc' && (
        <>
          <rect x="5" y="2.8" width="14" height="18.4" rx="1.6" />
          <path d="M8 6.6h8M8.4 11.5h.2M12 11.5h.2M15.6 11.5h.2M8.4 14.8h.2M12 14.8h.2M15.6 14.8h.2M8.4 18h.2M12 18h.2M15.6 18h.2" />
        </>
      )}
      {name === 'tasks' && <path d="M3 20.5h18M6 20.5v-6M10.5 20.5V8M15 20.5v-9M19.5 20.5V4.5" />}
      {name === 'lock' && (
        <>
          <rect x="5" y="10.5" width="14" height="10.5" rx="1.6" />
          <path d="M8 10.5V7.4a4 4 0 0 1 8 0v3.1M12 14.6v2.6" />
        </>
      )}
      {name === 'sleep' && <path d="M19.5 14.2A8.2 8.2 0 0 1 9.8 4.5a8.2 8.2 0 1 0 9.7 9.7z" />}
      {name === 'restart' && <path d="M19.6 12a7.6 7.6 0 1 1-2.4-5.5M19.8 3.4v4.2h-4.2" />}
      {name === 'full' && <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />}
      {name === 'send' && <path d="M4 12h15M13 6l6 6-6 6" />}
      {name === 'pulse' && <path d="M2.5 12h4l2.2-6 3.6 12 2.6-8 1.6 2h5" />}
      {name === 'files' && (
        <>
          <path d="M2.5 6.5h7l2 2.2h10v10.8h-19z" />
          <path d="M2.5 10.5h19" />
        </>
      )}
      {name === 'browser' && (
        <>
          <circle cx="12" cy="12" r="9.2" />
          <ellipse cx="12" cy="12" rx="4" ry="9.2" />
          <path d="M3 12h18M4.4 7.2h15.2M4.4 16.8h15.2" />
        </>
      )}
      {name === 'settings' && (
        <>
          {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
            <rect
              key={a}
              className="ico-solid"
              x="10.5"
              y="1.6"
              width="3"
              height="4.4"
              rx="0.5"
              transform={`rotate(${a} 12 12)`}
            />
          ))}
          <circle cx="12" cy="12" r="6.4" />
          <circle cx="12" cy="12" r="2.6" />
        </>
      )}
      {name === 'power' && (
        <>
          <path d="M12 2.8v9" />
          <path d="M6.6 6.2a8.4 8.4 0 1 0 10.8 0" />
        </>
      )}
      {name === 'mic' && (
        <>
          <rect x="8.6" y="2.6" width="6.8" height="11.6" rx="3.4" />
          <path d="M5.2 11.2a6.8 6.8 0 0 0 13.6 0M12 18v3.4M8.4 21.4h7.2" />
        </>
      )}
      {name === 'link' && (
        <>
          <path d="M2.4 9.4a14 14 0 0 1 19.2 0M5.6 12.9a9.2 9.2 0 0 1 12.8 0M8.8 16.3a4.6 4.6 0 0 1 6.4 0" />
          <circle className="ico-solid" cx="12" cy="19.6" r="1.3" />
        </>
      )}
    </svg>
  )
}

/** Four rising bars. Lit when the link they stand for is up. */
function Bars({ on }: { on: boolean }) {
  return (
    <span className="bars" data-on={on ? '1' : '0'} aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  )
}

/* ------------------------------------------------------------------ frames */

/** A panel: cut-cornered frame, a titled header, and whatever goes inside. */
function Panel({
  title,
  className,
  aside,
  children,
}: {
  title: string
  className: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section className={`dp ${className}`} aria-label={title}>
      <div className="dp-frame" aria-hidden="true">
        <i className="dp-k dp-k-a" />
        <i className="dp-k dp-k-b" />
      </div>
      <header className="dp-head">
        <span className="dp-chev">&gt;</span>
        <span className="dp-title">{title}</span>
        <span className="dp-rule" />
        {aside}
      </header>
      <div className="dp-body">{children}</div>
    </section>
  )
}

/* ----------------------------------------------------------------- top bar */

function TopBar({ brand, online }: { brand: boolean; online: boolean }) {
  const now = useNow(1000)
  const [time, meridiem] = clockParts(now)
  const date = now.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  })

  return (
    <header className="dash-top">
      <svg className="dash-frame" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
        <path
          className="f-fill"
          d="M0,6 L1000,6 L1000,68 L988,82 L690,82 L672,98 L328,98 L310,82 L12,82 L0,68 Z"
        />
        <path d="M0,10 L0,68 L12,82 L310,82 L328,98 L672,98 L690,82 L988,82 L1000,68 L1000,10" />
        <path className="f-hot" d="M0,36 L0,68 L12,82 L74,82" />
        <path className="f-hot" d="M926,82 L988,82 L1000,68 L1000,36" />
        <path className="f-hot" d="M410,98 L590,98" />
      </svg>

      <div className="dt-left">
        <span className="dt-tag">
          <span>{profile.org}</span>
        </span>
      </div>

      <div className="dt-brand">
        {brand && (
          <>
            <div className="dt-mark">J.A.R.V.I.S.</div>
            <div className="dt-sub">Just A Rather Very Intelligent System</div>
          </>
        )}
      </div>

      <div className="dt-right">
        <span className="dt-date">{date}</span>
        <span className="dt-sep" />
        <span className="dt-time">
          {time}
          <small>{meridiem}</small>
        </span>
        <Bars on={online} />
      </div>
    </header>
  )
}

/* --------------------------------------------------------- system overview */

/** A wireframe helm for the overview panel — the eyes light with the phase. */
function Helm() {
  return (
    <svg className="helm" viewBox="0 0 120 140" aria-hidden="true">
      <path
        className="helm-line"
        d="M60 6C86 6 104 22 106 48L108 84C108 98 100 110 92 118L78 132H42L28 118C20 110 12 98 12 84L14 48C16 22 34 6 60 6Z"
      />
      <path className="helm-line" d="M34 40L60 34L86 40L90 72L80 96L72 118H48L40 96L30 72Z" />
      <path
        className="helm-line helm-dim"
        d="M34 40L44 57L60 59L76 57L86 40M60 6V34M36 19L45 37M84 19L75 37M30 72L14 62M90 72L106 62M40 96L24 104M80 96L96 104M48 118L52 109H68L72 118M52 102H68"
      />
      <path className="helm-eye" d="M37 66L55 70L53 77L38 74Z" />
      <path className="helm-eye" d="M83 66L65 70L67 77L82 74Z" />
    </svg>
  )
}

/** 11520 -> "3h 12m"; a machine up for days reads in days. */
function formatUptime(seconds: number | undefined): string {
  if (seconds == null) return '—'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`
}

function Overview({ place, stats }: { place: Place; stats: SystemStats | null }) {
  const phase = useStore((s) => s.phase)
  const location = profile.location || place.country || place.city

  return (
    <Panel title="System Overview" className="dash-overview">
      <div className="do-grid">
        <Helm />
        <dl className="do-rows">
          <dt>Status</dt>
          <dd className="do-status" data-rest={phase === 'dormant' || phase === 'waking' ? '1' : '0'}>
            {STATUS[phase]}
          </dd>
          <dt>Mode</dt>
          {/* Says what he is actually allowed to do, not what sounds good. */}
          <dd>{stats?.pc ? 'Operator' : 'Assistant'}</dd>
          <dt>User</dt>
          <dd>{profile.user || 'Guest'}</dd>
          <dt>Location</dt>
          <dd>{location}</dd>
          <dt>Uptime</dt>
          <dd>{formatUptime(stats?.uptime)}</dd>
        </dl>
      </div>
    </Panel>
  )
}

/* ------------------------------------------------------------ quick access */

function QuickAccess({ operator }: { operator: boolean }) {
  // With PC control on, each tile opens the real thing on this computer. With
  // it off the bridge will refuse, so the tiles fall back to what a page can
  // do by itself rather than sitting there as buttons that only raise errors.
  const tiles: { icon: IconName; label: string; hint: string; run: () => void }[] = operator
    ? [
        { icon: 'files', label: 'Files', hint: 'Open File Explorer', run: () => void pc('folder', 'home') },
        { icon: 'browser', label: 'Browser', hint: 'Open your browser', run: () => void pc('website', profile.browserUrl) },
        { icon: 'settings', label: 'Settings', hint: 'Open Windows Settings', run: () => void pc('settings', 'home') },
        { icon: 'download', label: 'Downloads', hint: 'Open your Downloads folder', run: () => void pc('folder', 'downloads') },
        { icon: 'note', label: 'Notepad', hint: 'Open Notepad', run: () => void pc('app', 'notepad') },
        { icon: 'calc', label: 'Calculator', hint: 'Open Calculator', run: () => void pc('app', 'calculator') },
        { icon: 'tasks', label: 'Tasks', hint: 'Open Task Manager', run: () => void pc('app', 'task manager') },
        { icon: 'pulse', label: 'Diagnose', hint: 'Voice diagnostics panel', run: toggleDiagnostics },
      ]
    : [
        {
          icon: 'files',
          label: 'Files',
          hint: 'Ask JARVIS to list the files in his workspace',
          run: () => actions.ask('Show me the files in my workspace folder.'),
        },
        {
          icon: 'browser',
          label: 'Browser',
          hint: 'Open a new browser tab',
          run: () => window.open(profile.browserUrl, '_blank', 'noopener,noreferrer'),
        },
        { icon: 'pulse', label: 'Diagnose', hint: 'Voice diagnostics panel', run: toggleDiagnostics },
        { icon: 'sleep', label: 'Standby', hint: 'Stand JARVIS down', run: () => actions.standDown() },
      ]

  return (
    <Panel title="Quick Access" className={`dash-quick${operator ? ' dash-quick-wide' : ''}`}>
      <div className="dq-grid">
        {tiles.map((t) => (
          <button
            key={t.label}
            type="button"
            className="dq-tile"
            title={t.hint}
            onClick={(e) => {
              // Give the focus back, or the next press of the space bar — which
              // means "talk" everywhere else on this page — re-clicks the tile.
              e.currentTarget.blur()
              t.run()
            }}
          >
            <Icon name={t.icon} />
            <span>{t.label}</span>
          </button>
        ))}
      </div>
    </Panel>
  )
}

/* --------------------------------------------------------- voice assistant */

function MicButton() {
  const ref = useRef<HTMLButtonElement>(null)
  const phase = useStore((s) => s.phase)

  useEffect(() => {
    // The ring breathes with the microphone. Written straight to a CSS
    // variable: sixty React renders a second to scale one circle is waste.
    let raf = 0
    const tick = () => {
      ref.current?.style.setProperty('--lvl', useStore.getState().level.toFixed(3))
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <button
      ref={ref}
      type="button"
      className="dv-mic"
      data-live={phase === 'listening' || phase === 'waking' ? '1' : '0'}
      title="Talk to JARVIS (Space)"
      aria-label="Talk to JARVIS"
      onClick={(e) => {
        e.currentTarget.blur()
        actions.talk()
      }}
    >
      <Icon name="mic" />
    </button>
  )
}

function VoicePanel({ hints }: { hints: boolean }) {
  const phase = useStore((s) => s.phase)
  const caption = useStore((s) => s.caption)
  const turns = useStore((s) => s.turns)
  const scroller = useRef<HTMLDivElement>(null)

  const last = turns[turns.length - 1]
  const said = last?.role === 'user' ? last : turns[turns.length - 2]
  const reply = last?.role === 'jarvis' ? last : null

  // Keep the newest words in view as an answer streams in.
  const tail = (reply?.text.length ?? 0) + caption.length
  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [tail, turns.length])

  let body: ReactNode
  if (caption) {
    // What the recogniser is hearing right now, before it is a finished turn.
    body = <p className="dv-line dv-hearing">{caption}</p>
  } else if (last) {
    body = (
      <>
        {said?.role === 'user' && <p className="dv-you">{said.text}</p>}
        <p className="dv-line">
          {reply ? (
            <DecodeText text={reply.text} />
          ) : (
            // A question with no answer under it is either still being worked
            // on or never got one. Say which — "working" left up after he has
            // gone back to standby is a promise nobody is keeping.
            <span className="dv-wait">
              {phase === 'thinking' || phase === 'tooling' ? 'Working on it…' : 'No reply came back.'}
            </span>
          )}
        </p>
      </>
    )
  } else {
    body = (
      <>
        <p className="dv-line">
          Hello, {profile.user || 'sir'}.
          <br />
          How can I help you today?
        </p>
        {hints && <Suggestions />}
      </>
    )
  }

  return (
    <Panel
      title="Voice Assistant"
      className="dash-voice"
      aside={
        <span className="dv-dots" data-on={isBusy(phase) ? '1' : '0'} aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      }
    >
      <div className="dv-grid">
        <MicButton />
        <div className="dv-text" ref={scroller} aria-live="polite">
          {body}
        </div>
      </div>
    </Panel>
  )
}

/* ----------------------------------------------------------- system status */

const pct = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n)}%`)

function Gauge({ label, value }: { label: string; value: number | null | undefined }) {
  return (
    <>
      <span className="ds-k">{label}</span>
      <span className="ds-bar">
        <i style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} />
      </span>
      <span className="ds-v">{pct(value)}</span>
    </>
  )
}

/** Recent throughput as a trace. Scaled to its own peak, floored at 8 KB/s so
 *  an idle link draws a quiet line rather than amplified noise. */
function Trace({ data }: { data: number[] }) {
  const points = useMemo(() => {
    if (data.length < 2) return '0,21 100,21'
    const peak = Math.max(8192, ...data)
    return data
      .map((v, i) => {
        const x = (i / (data.length - 1)) * 100
        const y = 21 - (v / peak) * 18
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')
  }, [data])

  return (
    <svg className="ds-trace" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} />
    </svg>
  )
}

function SystemStatus({ stats, traffic }: { stats: SystemStats | null; traffic: number[] }) {
  return (
    <Panel title="System Status" className="dash-status">
      <div className="ds-grid">
        <Gauge label="CPU usage" value={stats?.cpu} />
        <Gauge label="RAM usage" value={stats?.mem} />
        <Gauge label="Disk usage" value={stats?.disk} />
        <span className="ds-k">Network</span>
        <Trace data={traffic} />
        <span className="ds-v ds-rate">
          {stats?.net ? formatRate(stats.net.down + stats.net.up) : '—'}
        </span>
      </div>
    </Panel>
  )
}

/* ------------------------------------------------------------- world clock */

function WorldClock({ place }: { place: Place }) {
  const now = useNow(1000)
  const [time, meridiem] = clockParts(now)
  const [x, y] = project(place.lat, place.lon)

  return (
    <Panel title="World Clock" className="dash-clock">
      <div className="dc-wrap">
        <svg className="dc-map" viewBox={`0 0 ${MAP_W} ${MAP_H}`} aria-hidden="true">
          <path className="dc-land" d={LAND_PATH} />
          <g transform={`translate(${x} ${y})`}>
            <circle className="dc-ping" r="7" />
            <circle className="dc-pin" r="2.4" />
          </g>
        </svg>
        <div className="dc-foot">
          <span className="dc-city">
            {place.city}
            {place.code && `, ${place.code}`}
          </span>
          <span className="dc-time">
            {time}
            <small>{meridiem}</small>
          </span>
        </div>
      </div>
    </Panel>
  )
}

/* -------------------------------------------------------- active processes */

function Processes({ stats }: { stats: SystemStats | null }) {
  const rows = stats?.procs.slice(0, 4) ?? []
  const peak = Math.max(1, ...rows.map((p) => p.mb))
  return (
    <Panel title="Active Processes" className="dash-procs">
      {rows.length === 0 ? (
        <div className="dpr-empty">{stats ? 'Nothing to report' : 'No telemetry'}</div>
      ) : (
        <ul className="dpr-list">
          {rows.map((p) => (
            <li key={p.name} style={{ ['--share' as string]: `${(p.mb / peak) * 100}%` }}>
              <span className="dpr-glyph" aria-hidden="true">
                {p.name.charAt(0)}
              </span>
              <span className="dpr-name">{p.name}</span>
              <span className="dpr-mem">{p.mb.toLocaleString('en-US')} MB</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

/* ------------------------------------------------------------------ centre */

/** Deterministic per-bar variety, so the trace is lively but never random. */
const BAR_COUNT = 57
const BAR_SEED = Array.from({ length: BAR_COUNT }, (_, i) => {
  const n = Math.sin(i * 12.9898) * 43758.5453
  return n - Math.floor(n)
})

/**
 * The voice trace under the reactor.
 *
 * Driven by the same level the reactor pulses to: the microphone while he is
 * listening, his own voice while he is speaking. At rest it idles as a thin
 * line. Drawn on a canvas from the frame loop — it never touches React.
 */
function Waveform() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return

    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let raf = 0
    let energy = 0.04
    let frame = 0
    let colour = '#1fb6ff'

    const draw = (t: number) => {
      const w = canvas.clientWidth
      const h = canvas.clientHeight
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
      }
      // The stylesheet owns the colour; re-read it a few times a second so a
      // theme change reaches the canvas without a per-frame style lookup.
      if (frame++ % 20 === 0) colour = getComputedStyle(canvas).color

      const { level, phase } = useStore.getState()
      const voiced = phase === 'listening' || phase === 'speaking' || phase === 'waking'
      const want = voiced ? Math.max(level, 0.1) : isBusy(phase) ? 0.2 : 0.045
      energy += (want - energy) * 0.16

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      ctx.fillStyle = colour
      ctx.shadowColor = colour
      ctx.shadowBlur = 8

      const pitch = w / BAR_COUNT
      const bar = Math.max(1.5, pitch * 0.34)
      for (let i = 0; i < BAR_COUNT; i++) {
        const u = (i + 0.5) / BAR_COUNT
        // Tall in the middle, tapering to nothing at either end.
        const envelope = Math.pow(Math.sin(Math.PI * u), 1.7)
        const wobble = still
          ? 0.75
          : 0.55 + 0.45 * Math.sin(t * 0.004 * (1 + BAR_SEED[i] * 1.6) + i * 0.83)
        const height = Math.max(1.5, (0.05 + energy * wobble) * envelope * h)
        ctx.globalAlpha = 0.35 + 0.65 * envelope
        ctx.fillRect(i * pitch + (pitch - bar) / 2, (h - height) / 2, bar, height)
      }
      ctx.globalAlpha = 1

      if (!still) raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])

  return <canvas ref={ref} className="dash-wave" aria-hidden="true" />
}

/** Sixty graduations, every fifth one longer — a bezel for the reactor. */
const TICKS = Array.from({ length: 60 }, (_, i) => i)

/**
 * The instrument rings around the reactor. Pure decoration, and honest about
 * it: nothing here pretends to be a reading. It turns slowly at rest and
 * faster while he is working, so the frame itself shows effort.
 */
function Reticle() {
  return (
    <svg className="dash-reticle" viewBox="-100 -100 200 200" aria-hidden="true">
      <g className="rt-ticks">
        {TICKS.map((i) => (
          <path
            key={i}
            d={i % 5 === 0 ? 'M0 -98V-92' : 'M0 -98V-95.5'}
            transform={`rotate(${i * 6})`}
            className={i % 5 === 0 ? 'rt-major' : undefined}
          />
        ))}
      </g>
      <g className="rt-arcs">
        <path d="M-88.6 -15.6A90 90 0 0 1 -57.9 -68.9" />
        <path d="M57.9 -68.9A90 90 0 0 1 88.6 -15.6" />
        <path d="M88.6 15.6A90 90 0 0 1 57.9 68.9" />
        <path d="M-57.9 68.9A90 90 0 0 1 -88.6 15.6" />
      </g>
      <g className="rt-marks">
        <path d="M-6 -86H6M0 -86V-80" />
        <path d="M-6 86H6M0 86V80" />
        <path d="M-86 -6V6M-86 0H-80" />
        <path d="M86 -6V6M86 0H80" />
      </g>
    </svg>
  )
}

/**
 * Typing as an equal to speaking.
 *
 * A voice interface with no keyboard path is unusable in a quiet room, with a
 * bad microphone, or for anything you would rather not say out loud. Whatever
 * is typed here goes down exactly the same road as a spoken turn.
 */
function CommandBar() {
  const phase = useStore((s) => s.phase)
  const [text, setText] = useState('')

  const submit = () => {
    const said = text.trim()
    if (!said) return
    setText('')
    actions.ask(said)
  }

  return (
    <form
      className="dash-cmd"
      data-busy={isBusy(phase) ? '1' : '0'}
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <span className="dash-cmd-prompt" aria-hidden="true">
        &gt;
      </span>
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        // Escape hands the keyboard back to the page, where Space means talk.
        onKeyDown={(e) => {
          if (e.key === 'Escape') e.currentTarget.blur()
        }}
        placeholder={
          phase === 'dormant' || phase === 'waking'
            ? 'Type a command, or say “Hey Jarvis”'
            : `${TAGLINE[phase]}…`
        }
        aria-label="Type a command for JARVIS"
        spellCheck={false}
        autoComplete="off"
        maxLength={400}
      />
      <button type="submit" title="Send" aria-label="Send">
        <Icon name="send" />
      </button>
    </form>
  )
}

function Centre() {
  const reactor = useStore((s) => s.ui.reactor.visible)

  return (
    <>
      {reactor && <Reticle />}
      {reactor && <div className="dash-mark">J.A.R.V.I.S.</div>}
      <Waveform />
      <CommandBar />
    </>
  )
}

/* ------------------------------------------------------------------- power */

type PowerKind = 'lock' | 'sleep' | 'restart' | 'shutdown'

const POWER: { kind: PowerKind; icon: IconName; label: string; confirm: boolean }[] = [
  { kind: 'lock', icon: 'lock', label: 'Lock', confirm: false },
  { kind: 'sleep', icon: 'sleep', label: 'Sleep', confirm: true },
  { kind: 'restart', icon: 'restart', label: 'Restart', confirm: true },
  { kind: 'shutdown', icon: 'power', label: 'Shut down', confirm: true },
]

/**
 * Lock, sleep, restart, shut down.
 *
 * The three that end your session take two presses: the first arms the button
 * and says so, the second — within four seconds — does it. Restart and shut
 * down then wait thirty seconds, with a cancel button here and Windows' own
 * warning on screen. A stray click on a decorative-looking dashboard should
 * never be able to turn the computer off.
 */
function PowerCluster() {
  const [armed, setArmed] = useState<PowerKind | null>(null)
  const [pending, setPending] = useState<PowerKind | null>(null)
  const timers = useRef<{ arm?: ReturnType<typeof setTimeout>; pend?: ReturnType<typeof setTimeout> }>({})

  useEffect(() => {
    const t = timers.current
    return () => {
      clearTimeout(t.arm)
      clearTimeout(t.pend)
    }
  }, [])

  const press = async (kind: PowerKind, confirm: boolean) => {
    if (confirm && armed !== kind) {
      setArmed(kind)
      clearTimeout(timers.current.arm)
      timers.current.arm = setTimeout(() => setArmed(null), 4000)
      return
    }
    setArmed(null)
    const result = await pc('power', kind)
    if (result.ok && (kind === 'restart' || kind === 'shutdown')) {
      setPending(kind)
      clearTimeout(timers.current.pend)
      timers.current.pend = setTimeout(() => setPending(null), 30000)
    }
  }

  if (pending) {
    return (
      <div className="db-power">
        <span className="db-power-note">
          {pending === 'shutdown' ? 'Shutting down' : 'Restarting'} in 30 seconds
        </span>
        <button
          type="button"
          className="db-pbtn db-pbtn-cancel"
          onClick={async (e) => {
            e.currentTarget.blur()
            await pc('power', 'cancel')
            clearTimeout(timers.current.pend)
            setPending(null)
          }}
        >
          Cancel
        </button>
      </div>
    )
  }

  return (
    <div className="db-power">
      {POWER.map((p) => (
        <button
          key={p.kind}
          type="button"
          className="db-pbtn"
          data-armed={armed === p.kind ? '1' : '0'}
          title={armed === p.kind ? `Press again to ${p.label.toLowerCase()}` : p.label}
          aria-label={p.label}
          onClick={(e) => {
            e.currentTarget.blur()
            void press(p.kind, p.confirm)
          }}
        >
          <Icon name={p.icon} />
          {armed === p.kind && <span>Confirm {p.label.toLowerCase()}?</span>}
        </button>
      ))}
    </div>
  )
}

/** Fills the whole screen, which is most of what makes this feel like a shell. */
function FullscreenButton() {
  return (
    <button
      type="button"
      className="db-pbtn"
      title="Full screen (F11)"
      aria-label="Toggle full screen"
      onClick={(e) => {
        e.currentTarget.blur()
        if (document.fullscreenElement) void document.exitFullscreen()
        else void document.documentElement.requestFullscreen().catch(() => {})
      }}
    >
      <Icon name="full" />
    </button>
  )
}

/* -------------------------------------------------------------- bottom bar */

function BottomBar({ online, operator }: { online: boolean; operator: boolean }) {
  const error = useStore((s) => s.error)
  const voice = useStore((s) => s.voice)
  const linkText = online ? 'Connected' : BACKEND === 'bridge' ? 'Bridge offline' : 'Offline'

  return (
    <footer className="dash-bottom">
      <svg className="dash-frame" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
        <path
          className="f-fill"
          d="M0,94 L0,30 L12,14 L204,14 L224,46 L644,46 L664,14 L988,14 L1000,30 L1000,94 Z"
        />
        <path d="M0,94 L0,30 L12,14 L204,14 L224,46 L644,46 L664,14 L988,14 L1000,30 L1000,94 Z" />
        <path className="f-hot" d="M0,62 L0,30 L12,14 L74,14" />
        <path className="f-hot" d="M926,14 L988,14 L1000,30 L1000,62" />
        <path className="f-hot" d="M350,46 L520,46" />
      </svg>

      <div className="db-link" data-on={online ? '1' : '0'}>
        <Icon name="link" />
        <span className="db-link-text">
          <span className="db-k">Connection status</span>
          <span className="db-v">{linkText}</span>
        </span>
        <Bars on={online} />
      </div>

      <div className="db-mid">
        {error ? (
          <span className="db-error" role="alert">
            {error}
          </span>
        ) : (
          <span className="db-hint">
            say <b>“hey jarvis”</b> · <kbd>Space</kbd> talk · <kbd>G</kbd> hands · <kbd>D</kbd> diagnostics
            {voice && (
              <>
                {' · '}
                <kbd>V</kbd> {voice.replace(/\(.*?\)/g, '').trim()}
              </>
            )}
          </span>
        )}
      </div>

      <div className="db-tag">
        <span className="db-tag-text">
          {profile.org} <em>{'//'}</em> J.A.R.V.I.S. v5.0
        </span>
        {operator && <PowerCluster />}
        <FullscreenButton />
      </div>
    </footer>
  )
}

/* --------------------------------------------------------------- dashboard */

export function Dashboard() {
  const phase = useStore((s) => s.phase)
  const chrome = useStore((s) => s.ui.chrome)
  const live = phase !== 'offline' && phase !== 'boot'
  const feed = useSystem(live)
  const place = useMemo(localPlace, [])
  const operator = Boolean(feed.stats?.pc)

  return (
    <div className="dash">
      <TopBar brand={chrome.brand} online={feed.online} />

      {/* `systems` used to mean the one rail of integrations. It now governs
          the instrument panels as a group, so "hide the systems" still clears
          the sides of the screen the way it always did. */}
      <div className={`dash-col dash-left${chrome.systems ? '' : ' dash-col-solo'}`}>
        {chrome.systems && (
          <>
            <Overview place={place} stats={feed.stats} />
            <QuickAccess operator={operator} />
          </>
        )}
        {chrome.transcript && <VoicePanel hints={chrome.suggestions} />}
      </div>

      {chrome.systems && (
        <div className="dash-col dash-right">
          <SystemStatus stats={feed.stats} traffic={feed.traffic} />
          <WorldClock place={place} />
          <Processes stats={feed.stats} />
        </div>
      )}

      <Centre />
      <BottomBar online={feed.online} operator={operator} />
    </div>
  )
}
