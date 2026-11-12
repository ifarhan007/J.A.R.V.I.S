import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { appIconUrl, installedApps, pc, type InstalledApp } from '../lib/pc'
import { settle } from '../lib/approval'
import './overlays.css'

/**
 * The two things that take over the screen: the menu of every installed
 * application, and the box that asks before anything runs as administrator.
 *
 * Both swallow the keyboard while they are up. Everywhere else on this page a
 * bare key is a command — Space talks, G turns the camera on — and none of
 * that should fire because someone is typing "spotify" into a search box.
 */

/* ---------------------------------------------------------------- app menu */

/** The one group that is not a letter: games, gathered at the top. */
const GAMES = 'Games'

const letterOf = (name: string) => {
  const c = name.trim().charAt(0).toUpperCase()
  return c >= 'A' && c <= 'Z' ? c : '#'
}

function AppTile({ app, onOpen }: { app: InstalledApp; onOpen: (name: string) => void }) {
  const [broken, setBroken] = useState(false)
  return (
    <button type="button" className="am-tile" title={`Open ${app.name}`} onClick={() => onOpen(app.name)}>
      <span className="am-icon">
        {app.icon && !broken ? (
          <img src={appIconUrl(app.icon)} alt="" loading="lazy" onError={() => setBroken(true)} />
        ) : (
          <b>{letterOf(app.name)}</b>
        )}
      </span>
      <span className="am-name">{app.name}</span>
    </button>
  )
}

function AppMenu() {
  const close = () => useStore.getState().setAppsOpen(false)
  const [apps, setApps] = useState<InstalledApp[] | null>(null)
  const [query, setQuery] = useState('')
  const [opening, setOpening] = useState('')
  const body = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let gone = false
    void installedApps().then((list) => {
      if (!gone) setApps(list)
    })
    return () => {
      gone = true
    }
  }, [])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!apps) return []
    if (!q) return apps
    // Names that start with what was typed come before names that contain it.
    return apps
      .filter((a) => a.name.toLowerCase().includes(q))
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)))
  }, [apps, query])

  const groups = useMemo(() => {
    const by = new Map<string, InstalledApp[]>()
    for (const a of shown) {
      const k = a.game ? GAMES : letterOf(a.name)
      by.set(k, [...(by.get(k) ?? []), a])
    }
    // Games first, then the alphabet, then whatever starts with a digit.
    const rank = (k: string) => (k === GAMES ? 0 : k === '#' ? 2 : 1)
    return [...by.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
  }, [shown])

  const open = (name: string) => {
    setOpening(name)
    void pc('app', name).then((r) => {
      if (r.ok) close()
      else setOpening('')
    })
  }

  const searching = query.trim() !== ''

  return (
    <div
      className="ov-veil"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') close()
      }}
    >
      <section className="am" role="dialog" aria-modal="true" aria-label="Applications">
        <header className="am-head">
          <span className="am-bar" />
          <h2>Applications</h2>
          <span className="am-count">
            {apps ? `${shown.length} ${searching ? 'found' : 'installed'}` : 'Scanning'}
          </span>
          <form
            className="am-search"
            onSubmit={(e) => {
              e.preventDefault()
              if (shown[0]) open(shown[0].name)
            }}
          >
            <span aria-hidden="true">&gt;</span>
            <input
              autoFocus
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search — Enter opens the first match"
              aria-label="Search applications"
              spellCheck={false}
              autoComplete="off"
              maxLength={60}
            />
          </form>
          <button type="button" className="am-close" onClick={close} aria-label="Close" title="Close (Esc)">
            ×
          </button>
        </header>

        <div className="am-main">
          {!searching && groups.length > 1 && (
            <nav className="am-rail" aria-label="Jump to letter">
              {groups.map(([letter]) => (
                <button
                  key={letter}
                  type="button"
                  onClick={() =>
                    body.current
                      ?.querySelector(`[data-letter="${letter}"]`)
                      // A jump, not a glide: the glide silently does nothing
                      // on some machines, and a rail that does nothing when
                      // pressed is worse than one that moves abruptly.
                      ?.scrollIntoView({ block: 'start' })
                  }
                >
                  {letter === GAMES ? '★' : letter}
                </button>
              ))}
            </nav>
          )}

          <div className="am-body" ref={body}>
            {apps === null && <p className="am-note">Reading what is installed…</p>}
            {apps !== null && shown.length === 0 && (
              <p className="am-note">{apps.length ? 'Nothing installed matches that.' : 'The application list could not be read.'}</p>
            )}
            {searching ? (
              <div className="am-grid">
                {shown.map((a) => (
                  <AppTile key={a.name} app={a} onOpen={open} />
                ))}
              </div>
            ) : (
              groups.map(([letter, list]) => (
                <div key={letter} className="am-group" data-letter={letter}>
                  <h3>
                    <span>{letter}</span>
                  </h3>
                  <div className="am-grid">
                    {list.map((a) => (
                      <AppTile key={a.name} app={a} onOpen={open} />
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <footer className="am-foot">
          <span>{opening ? `Opening ${opening}…` : 'Click to open · Esc to close'}</span>
          <span>Say “open” and the name, and JARVIS will do it for you</span>
        </footer>
      </section>
    </div>
  )
}

/* ---------------------------------------------------------------- approval */

/**
 * "JARVIS wants to run this as administrator."
 *
 * Shows the exact command, because the sentence describing it was written by
 * the same model that wants to run it. Deny has the focus, so a stray Enter or
 * Space is a no. Approving here is the first of two locks: Windows then asks
 * again with its own prompt, which nothing on this page can answer.
 */
function ApprovalBox({ reason, command }: { reason: string; command: string }) {
  const deny = useRef<HTMLButtonElement>(null)
  useEffect(() => deny.current?.focus(), [])

  return (
    <div
      className="ov-veil ov-veil-alert"
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') settle(false)
      }}
    >
      <section className="ap" role="alertdialog" aria-modal="true" aria-label="Administrator access requested">
        <header className="ap-head">
          <span className="am-bar" />
          <h2>Administrator access requested</h2>
        </header>
        <p className="ap-reason">{reason || 'JARVIS wants to run a command as administrator.'}</p>
        <div className="ap-label">Exactly what will run</div>
        <pre className="ap-cmd">{command}</pre>
        <p className="ap-note">
          Nothing runs unless you approve. Windows will then ask you once more with its own prompt.
        </p>
        <div className="ap-timer" aria-hidden="true">
          <i />
        </div>
        <div className="ap-actions">
          <button ref={deny} type="button" className="ap-btn" onClick={() => settle(false)}>
            Deny
          </button>
          <button type="button" className="ap-btn ap-btn-go" onClick={() => settle(true)}>
            Approve
          </button>
        </div>
      </section>
    </div>
  )
}

export function Overlays() {
  const appsOpen = useStore((s) => s.appsOpen)
  const approval = useStore((s) => s.approval)
  return (
    <>
      {appsOpen && <AppMenu />}
      {/* Keyed by request, so a second request never inherits the first one's
          countdown or focus. */}
      {approval && <ApprovalBox key={approval.id} reason={approval.reason} command={approval.command} />}
    </>
  )
}
