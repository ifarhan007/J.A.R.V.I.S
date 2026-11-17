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
    let last = performance.now()
    const tick = (now: number = performance.now()) => {
      // Eased by elapsed time, not per frame, so it breathes at the same pace
      // whether the screen is drawing 30 frames a second or 144.
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const el = ref.current
      if (el) {
        const { level, phase } = useStore.getState()
        const busy = phase === 'thinking' || phase === 'tooling'
        const want = phase === 'offline' ? 0 : Math.max(level, busy ? 0.35 : 0.08)
        smooth += (want - smooth) * Math.min(1, dt * 9)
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
      <Globe />
      <i className="orb-core" />
    </div>
  )
}

const TAU = Math.PI * 2
/** Where the globe sits in the picture: dead centre, this fraction of the half-width. */
const GLOBE_R = 0.403
/** The picture shows the globe from a little above; its equator is an ellipse this tilted. */
const TILT = 0.3
/** Seconds for one turn about its own axis. */
const TURN_S = 44
/** The unwrapped surface, in texels. */
const TW = 1024
const TH = 512

/** The picture's globe, peeled off and laid flat as a map: one byte of brightness per texel. */
function unwrap(img: HTMLImageElement): Uint8Array {
  const S = 900
  const off = document.createElement('canvas')
  off.width = off.height = S
  const c = off.getContext('2d', { willReadFrequently: true })!
  c.drawImage(img, 0, 0, S, S)
  const rgba = c.getImageData(0, 0, S, S).data
  const a = new Float32Array(S * S)
  for (let i = 0; i < a.length; i++) a[i] = rgba[i * 4 + 3]

  // Keep the dots and lines, drop the soft flare in the middle. The flare is a
  // light on the picture, not a mark on the globe: wrapped on with the rest it
  // would swing round like a blob. It is put back, standing still, by .orb-core.
  const blur = new Float32Array(a)
  const tmp = new Float32Array(S * S)
  const K = 9
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < S; y++) {
      let sum = 0
      for (let x = -K; x <= K; x++) sum += blur[y * S + Math.min(S - 1, Math.max(0, x))]
      for (let x = 0; x < S; x++) {
        tmp[y * S + x] = sum / (2 * K + 1)
        sum += blur[y * S + Math.min(S - 1, x + K + 1)] - blur[y * S + Math.max(0, x - K)]
      }
    }
    for (let x = 0; x < S; x++) {
      let sum = 0
      for (let y = -K; y <= K; y++) sum += tmp[Math.min(S - 1, Math.max(0, y)) * S + x]
      for (let y = 0; y < S; y++) {
        blur[y * S + x] = sum / (2 * K + 1)
        sum += tmp[Math.min(S - 1, y + K + 1) * S + x] - tmp[Math.max(0, y - K) * S + x]
      }
    }
  }
  const marks = new Float32Array(S * S)
  for (let i = 0; i < marks.length; i++) marks[i] = Math.max(0, Math.min(255, (a[i] - blur[i] * 0.92) * 1.7))

  // Only the points of light, not the grid. The picture's latitude and
  // longitude lines are long and joined to each other; the points are small
  // and on their own. So every connected patch of marks is measured, and any
  // patch longer than a dot is dropped. A dot that happens to sit on a line
  // goes with it, which is a fair price for a clean surface.
  const DOT = 8
  const keep = new Uint8Array(S * S)
  const seen = new Uint8Array(S * S)
  const stack: number[] = []
  const patch: number[] = []
  for (let start = 0; start < marks.length; start++) {
    if (seen[start] || marks[start] < 30) continue
    seen[start] = 1
    stack.push(start)
    patch.length = 0
    let x0 = S, x1 = 0, y0 = S, y1 = 0
    while (stack.length) {
      const i = stack.pop()!
      patch.push(i)
      const x = i % S
      const y = (i - x) / S
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue
          const n = ny * S + nx
          if (!seen[n] && marks[n] >= 30) {
            seen[n] = 1
            stack.push(n)
          }
        }
      }
    }
    if (x1 - x0 <= DOT && y1 - y0 <= DOT) for (const i of patch) keep[i] = 1
  }
  // Keep each dot's soft edge too, not just its bright core.
  const near = (i: number) => {
    const x = i % S
    const y = (i - x) / S
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx
        const ny = y + dy
        if (nx >= 0 && ny >= 0 && nx < S && ny < S && keep[ny * S + nx]) return true
      }
    return false
  }

  const mark = (x: number, y: number) => {
    const xi = Math.min(S - 1, Math.max(0, Math.round(x)))
    const yi = Math.min(S - 1, Math.max(0, Math.round(y)))
    const i = yi * S + xi
    return near(i) ? marks[i] : 0
  }

  const tex = new Uint8Array(TW * TH)
  const R = GLOBE_R * (S / 2)
  const sinT = Math.sin(TILT)
  const cosT = Math.cos(TILT)
  for (let ty = 0; ty < TH; ty++) {
    const lat = ((ty + 0.5) / TH) * Math.PI - Math.PI / 2
    for (let tx = 0; tx < TW; tx++) {
      let lon = ((tx + 0.5) / TW) * TAU - Math.PI
      // Only the near half was ever photographed. The far half is its mirror
      // image, so the map goes all the way round and the marks meet cleanly
      // where the two halves join instead of breaking at a seam.
      if (Math.abs(lon) > Math.PI / 2) lon = Math.sign(lon) * Math.PI - lon
      const x = Math.cos(lat) * Math.sin(lon)
      const y = Math.sin(lat)
      const z = Math.cos(lat) * Math.cos(lon)
      const sy = y * cosT - z * sinT
      const sz = y * sinT + z * cosT
      tex[ty * TW + tx] = sz > 0.02 ? mark(S / 2 + x * R, S / 2 - sy * R) : 0
    }
  }
  return tex
}

/** "rgb(1, 2, 3)" or "color(srgb 0.1 0.2 0.3)" to bytes. */
function rgbOf(css: string): [number, number, number] {
  const n = css.match(/-?[\d.]+/g)?.map(Number) ?? [160, 220, 255]
  return css.startsWith('color(') ? [n[0] * 255, n[1] * 255, n[2] * 255] : [n[0], n[1], n[2]]
}

/**
 * The globe in the middle of the picture, turning about its own axis.
 *
 * A flat picture can be spun like a dial but not turned like a ball. So the
 * picture's globe is unwrapped once into a map of its surface (see unwrap),
 * and every frame that map is wrapped back onto a sphere a little further
 * round. The marks are the picture's own; nothing is drawn that was not there.
 */
function Globe() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    let gone = false
    let tex: Uint8Array | null = null
    const img = new Image()
    img.onload = () => {
      if (!gone) tex = unwrap(img)
    }
    img.src = '/reactor-globe.webp'

    // For each pixel inside the disc: where it is, and which point of the map
    // it shows when the globe has not turned at all. Worked out once per size.
    let size = 0
    let count = 0
    let where = new Uint32Array(0)
    let column = new Float32Array(0)
    let row = new Uint32Array(0)
    let out: ImageData | null = null
    let painted = ''
    const fit = () => {
      const dpr = Math.min(1.5, window.devicePixelRatio || 1)
      size = Math.max(2, Math.min(520, Math.round(canvas.getBoundingClientRect().width * dpr)))
      canvas.width = canvas.height = size
      out = ctx.createImageData(size, size)
      painted = ''
      where = new Uint32Array(size * size)
      column = new Float32Array(size * size)
      row = new Uint32Array(size * size)
      count = 0
      const sinT = Math.sin(TILT)
      const cosT = Math.cos(TILT)
      for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
          const u = ((px + 0.5) / size) * 2 - 1
          const v = 1 - ((py + 0.5) / size) * 2
          const d = u * u + v * v
          if (d >= 1) continue
          const z = Math.sqrt(1 - d)
          const gy = v * cosT + z * sinT
          const gz = -v * sinT + z * cosT
          where[count] = (py * size + px) * 4
          column[count] = (Math.atan2(u, gz) / TAU + 0.5) * TW
          row[count] = Math.min(TH - 1, Math.floor((Math.asin(Math.max(-1, Math.min(1, gy))) / Math.PI + 0.5) * TH)) * TW
          count++
        }
      }
    }
    fit()
    const watch = new ResizeObserver(fit)
    watch.observe(canvas)

    let raf = 0
    let last = performance.now()
    let turned = 0
    let frame = 0
    /** The speed actually used, eased toward the one wanted, so it never jumps. */
    let speed = 1
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      raf = requestAnimationFrame(tick)
      if (document.hidden || !tex || !out) return
      const { phase } = useStore.getState()
      const want = phase === 'thinking' || phase === 'tooling' ? 2.2 : 1
      speed += (want - speed) * Math.min(1, dt * 1.5)
      if (!still) turned += (dt / TURN_S) * TW * speed
      turned %= TW

      const data = out.data
      // The colour follows the phase. Re-read now and then, and only repainted when it moves.
      if (frame++ % 8 === 0) {
        const css = getComputedStyle(canvas).color
        if (css !== painted) {
          painted = css
          const [r, g, b] = rgbOf(css)
          for (let i = 0; i < count; i++) {
            const o = where[i]
            data[o] = r
            data[o + 1] = g
            data[o + 2] = b
          }
        }
      }
      for (let i = 0; i < count; i++) {
        let t = column[i] - turned
        if (t < 0) t += TW
        const t0 = t | 0
        const f = t - t0
        const base = row[i]
        const a0 = tex[base + (t0 >= TW ? t0 - TW : t0)]
        const a1 = tex[base + (t0 + 1 >= TW ? t0 + 1 - TW : t0 + 1)]
        data[where[i] + 3] = a0 + (a1 - a0) * f
      }
      ctx.putImageData(out, 0, 0)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      gone = true
      cancelAnimationFrame(raf)
      watch.disconnect()
    }
  }, [])

  return <canvas ref={ref} className="orb-spin" />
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
    /** Eased toward the pace the phase asks for, so the fall speeds up and slows down rather than lurching. */
    let pace = 1
    let colour = ''
    let frame = 0
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      if (!document.hidden) {
        const { phase } = useStore.getState()
        const want = phase === 'thinking' || phase === 'tooling' ? 2.2 : phase === 'speaking' ? 1.4 : 1
        pace += (want - pace) * Math.min(1, dt * 1.5)
        // A style lookup forces the browser to settle styles first. Every frame,
        // that was a small stall sixty times a second; the colour changes rarely.
        if (frame++ % 15 === 0) colour = getComputedStyle(canvas).color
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
