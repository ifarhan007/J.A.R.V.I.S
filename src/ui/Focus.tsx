import { useEffect, useRef } from 'react'
import { useStore } from '../store'
import './dashboard-focus.css'

/**
 * The centre of the focus layout: a holographic globe where the 3D ring used
 * to be, with light falling behind it.
 *
 * The globe is one picture (public/reactor-globe.webp), used as a mask so its
 * colour is whatever the phase colour is: it turns with the state the way the
 * ring did. It breathes with the voice level, read in a frame loop rather than
 * through React, for the same reason the voice trace does: the level changes
 * every frame and nothing else here needs to re-render for it.
 *
 * A picture is also far cheaper to draw than the ring's full-screen shader,
 * which matters on a machine whose one graphics chip also runs the voice.
 */
export function Orb() {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let raf = 0
    let smooth = 0
    const tick = () => {
      const el = ref.current
      if (el) {
        const { level, phase } = useStore.getState()
        const busy = phase === 'thinking' || phase === 'tooling'
        const want = phase === 'offline' ? 0 : Math.max(level, busy ? 0.35 : 0.08)
        smooth += (want - smooth) * 0.14
        el.style.setProperty('--lvl', smooth.toFixed(3))
      }
      raf = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <div className="dash-orb" ref={ref} aria-hidden="true">
      <i className="orb-glow" />
      <i className="orb-globe" />
      <i className="orb-globe orb-globe-back" />
      <i className="orb-core" />
    </div>
  )
}

type Streak = { x: number; y: number; len: number; speed: number; alpha: number; width: number }

/**
 * Thin streaks of light falling behind the globe. Decoration, and cheap: a few
 * dozen lines on a 2D canvas, paused while the window is hidden.
 */
export function Rain() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    let w = 0
    let h = 0
    let streaks: Streak[] = []
    const spawn = (anywhere: boolean): Streak => ({
      x: Math.random() * w,
      y: anywhere ? Math.random() * h : -Math.random() * h * 0.4,
      len: h * (0.08 + Math.random() * 0.22),
      speed: h * (0.05 + Math.random() * 0.14),
      alpha: 0.25 + Math.random() * 0.55,
      width: Math.random() < 0.2 ? 3 : 2,
    })
    const size = () => {
      const r = canvas.getBoundingClientRect()
      w = canvas.width = Math.max(1, Math.round(r.width))
      h = canvas.height = Math.max(1, Math.round(r.height))
      streaks = Array.from({ length: Math.round(w / 22) }, () => spawn(true))
    }
    size()
    const watch = new ResizeObserver(size)
    watch.observe(canvas)

    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      if (!document.hidden) {
        const { phase } = useStore.getState()
        const pace = phase === 'thinking' || phase === 'tooling' ? 2.2 : phase === 'speaking' ? 1.4 : 1
        const colour = getComputedStyle(canvas).color
        ctx.clearRect(0, 0, w, h)
        for (let i = 0; i < streaks.length; i++) {
          const s = streaks[i]
          s.y += s.speed * pace * dt
          if (s.y - s.len > h) streaks[i] = spawn(false)
          const g = ctx.createLinearGradient(0, s.y - s.len, 0, s.y)
          g.addColorStop(0, 'transparent')
          g.addColorStop(1, colour)
          ctx.globalAlpha = s.alpha
          ctx.fillStyle = g
          ctx.fillRect(s.x, s.y - s.len, s.width, s.len)
        }
        ctx.globalAlpha = 1
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      watch.disconnect()
    }
  }, [])

  return <canvas ref={ref} className="dash-rain" aria-hidden="true" />
}
