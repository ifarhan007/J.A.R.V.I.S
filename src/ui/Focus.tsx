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
      <i className="orb-globe orb-globe-back" />
      <Sphere />
      <i className="orb-core" />
    </div>
  )
}

const TAU = Math.PI * 2
/** The axis leans toward the viewer, so the equator reads as an ellipse, as it does in the picture. */
const TILT = 0.36
/** One turn in about fifty seconds: slow enough to be a globe, not a fan. */
const TURN = TAU / 50

/**
 * The globe in the middle of the rings: a wireframe sphere, turning.
 *
 * The picture's own globe is flat, and a flat picture can only be spun like a
 * wheel. This one is drawn every frame from latitude and longitude lines, so
 * the far side really does pass behind the near side. Lines on the far side
 * are drawn fainter, which is most of what makes it read as a ball.
 */
function Sphere() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    let size = 0
    const fit = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      size = Math.max(1, Math.round(canvas.getBoundingClientRect().width * dpr))
      canvas.width = canvas.height = size
    }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(canvas)

    const sinT = Math.sin(TILT)
    const cosT = Math.cos(TILT)
    /** A point on the unit sphere at this latitude and longitude, turned and tilted. */
    const at = (lat: number, lon: number): [number, number, number] => {
      const x = Math.cos(lat) * Math.sin(lon)
      const y = Math.sin(lat)
      const z = Math.cos(lat) * Math.cos(lon)
      return [x, y * cosT - z * sinT, y * sinT + z * cosT]
    }

    let raf = 0
    let last = performance.now()
    let angle = 0
    let colour = ''
    let frame = 0
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      raf = requestAnimationFrame(tick)
      if (document.hidden) return
      // The colour follows the phase; reading it is a style lookup, so not every frame.
      if (frame++ % 20 === 0) colour = getComputedStyle(canvas).color
      const { phase } = useStore.getState()
      if (!still) angle += dt * TURN * (phase === 'thinking' || phase === 'tooling' ? 2.4 : 1)

      const c = size / 2
      const r = size * 0.47
      const front = new Path2D()
      const back = new Path2D()
      const line = (points: [number, number, number][]) => {
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1]
          const b = points[i]
          const path = a[2] + b[2] > 0 ? front : back
          path.moveTo(c + a[0] * r, c - a[1] * r)
          path.lineTo(c + b[0] * r, c - b[1] * r)
        }
      }
      // Meridians turn with the globe; parallels do not move, being circles round the axis.
      for (let m = 0; m < 12; m++) {
        const lon = angle + (m * TAU) / 12
        const pts: [number, number, number][] = []
        for (let s = 0; s <= 30; s++) pts.push(at(-Math.PI / 2 + (s * Math.PI) / 30, lon))
        line(pts)
      }
      for (let p = -2; p <= 2; p++) {
        const lat = (p * Math.PI) / 6
        const pts: [number, number, number][] = []
        for (let s = 0; s <= 60; s++) pts.push(at(lat, (s * TAU) / 60))
        line(pts)
      }

      ctx.clearRect(0, 0, size, size)
      ctx.strokeStyle = colour
      ctx.fillStyle = colour
      ctx.lineWidth = Math.max(1, size / 420)
      ctx.globalAlpha = 0.22
      ctx.stroke(back)
      ctx.globalAlpha = 0.85
      ctx.stroke(front)

      // The points of light on the surface, as in the picture: brighter in front.
      const dot = Math.max(1.5, size / 190)
      for (let la = -5; la <= 5; la++) {
        for (let lo = 0; lo < 24; lo++) {
          const [x, y, z] = at((la * Math.PI) / 12, angle + (lo * TAU) / 24 + (la % 2 ? TAU / 48 : 0))
          ctx.globalAlpha = z > 0 ? 0.95 : 0.2
          ctx.fillRect(c + x * r - dot / 2, c - y * r - dot / 2, dot, dot)
        }
      }

      // The rim.
      ctx.globalAlpha = 0.5
      ctx.beginPath()
      ctx.arc(c, c, r, 0, TAU)
      ctx.stroke()
      ctx.globalAlpha = 1
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      watch.disconnect()
    }
  }, [])

  return <canvas ref={ref} className="orb-sphere" />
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
