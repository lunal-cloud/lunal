import { watchWindowFocus } from '@/lib/windowFocus'
import { useEffect, useRef } from 'react'
import { cx } from '@/components/ui/cx'

/*
 * A slow field of dots behind a page. Flowing noise is thresholded against a
 * 4×4 ordered-dither pattern on a coarse grid (one cell = CELL CSS pixels),
 * so it reads as printed dots rather than a gradient. It answers the pointer:
 * a lens follows the cursor, bending the shapes and lighting up the faint
 * dots under it, and a click (anywhere that isn't a control) sends a ring
 * out that shoves the dots aside. It drifts unless the user prefers reduced
 * motion. Drawn on a small 2D canvas scaled up crisp: cheap enough to leave
 * running. The dots take the element's CSS color.
 */

const CELL = 3
const FPS = 24
/** Noise features per cell: lower is larger, calmer shapes. */
const SCALE = 0.021
const SPEED = 0.00018
/** How far a slow second layer bends the first, so shapes flow. */
const BEND = 1.4
const DENSITY = 0.1
const CONTRAST = 2.6
/** Dots this close under their threshold draw faint, a softer second tone. */
const HALO = 0.08
const HALO_ALPHA = 0.3
/** The noise is sampled every STEP cells and blended between: its shapes are far bigger than that. */
const STEP = 4
/** The cursor's reach in cells, how much it fills in, and how far (in cells) it bends the shapes. */
const GLOW_RADIUS = 29
const GLOW = 0.16
const LENS = 9
/** Rings from a click: speed (cells a second), thickness (cells), life (ms), shove (cells), extra fill. */
const RING_SPEED = 170
const RING_WIDTH = 7
const RING_LIFE = 1250
const RING_SHOVE = 10
const RING_FILL = 0.35
const MAX_RINGS = 6
/** A new color sweeps in from the bottom right over this long (ms), behind a ring like a click's. */
const RECOLOR_TIME = 1100
/** Where it starts, in CSS pixels from the bottom right: about where the color picker sits. */
const RECOLOR_FROM = 30
/** What a click on doesn't make a ring. */
const CONTROLS = 'a, button, input, textarea, select, summary, label, [role="button"], [role="menuitem"], [contenteditable="true"]'

// 4×4 ordered-dither thresholds, 0…1.
const ORDER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16)

/** A repeatable pseudo-random 0…1 for an integer lattice point. */
const lattice = (x: number, y: number, z: number) => {
  let n = (x * 1619 + y * 31337 + z * 6971) | 0
  n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d)
  n = Math.imul(n ^ (n >>> 12), 0x297a2d39)
  return ((n ^ (n >>> 15)) >>> 0) / 4294967296
}

const ease = (t: number) => t * t * (3 - 2 * t)
const mix = (a: number, b: number, t: number) => a + (b - a) * t

/** Smooth value noise in 3D (the third axis is time). */
const valueNoise = (x: number, y: number, z: number) => {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const z0 = Math.floor(z)
  const u = ease(x - x0)
  const v = ease(y - y0)
  const w = ease(z - z0)
  const layer = (zi: number) =>
    mix(mix(lattice(x0, y0, zi), lattice(x0 + 1, y0, zi), u), mix(lattice(x0, y0 + 1, zi), lattice(x0 + 1, y0 + 1, zi), u), v)
  return mix(layer(z0), layer(z0 + 1), w)
}

const readColor = (canvas: HTMLCanvasElement): [number, number, number] => {
  const match = getComputedStyle(canvas).color.match(/[\d.]+/g)
  return match ? [Number(match[0]), Number(match[1]), Number(match[2])] : [0, 149, 255]
}

/** The flowing field's value at a cell, before dithering. */
const fieldAt = (x: number, y: number, t: number) => {
  // Turned a little, so the shapes lean instead of lining up with the grid.
  const sx = (x * 0.94 + y * 0.34) * SCALE
  const sy = (y * 0.94 - x * 0.34) * SCALE
  const bend = (valueNoise(sx * 0.5, sy * 0.5, t * 0.6) - 0.5) * BEND
  const n = valueNoise(sx + bend, sy - bend, t) * 0.75 + valueNoise(sx * 2.3, sy * 2.3, t * 1.4) * 0.25
  return (n - 0.5) * CONTRAST + DENSITY
}

export default function DotField({
  className,
  color: dotColor,
  fade = 0,
}: {
  className?: string
  /** The dots' color; otherwise the element's CSS color. */
  color?: string
  /** Share of the height, from the bottom, over which it fades out. 0: none. */
  fade?: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  // Set by the drawing effect: sweeps the canvas's current CSS color in.
  const recolor = useRef<(() => void) | null>(null)

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)')
    let image: ImageData | null = null
    let samples = new Float32Array(0)
    let columns = 0
    let color = readColor(canvas)
    let frame = 0
    let last = 0
    let time = 0
    let visible = true
    // The cursor, in cells: where it is, where the lens is (following it smoothly), and how present it is.
    const cursor = { x: 0, y: 0, lensX: 0, lensY: 0, inside: false, strength: 0 }
    let rings: { x: number; y: number; start: number }[] = []
    // A color sweeping in: from the old one to the new, out from (x, y), across `reach` cells.
    let sweep: { from: [number, number, number]; to: [number, number, number]; x: number; y: number; reach: number; start: number } | null =
      null

    const resize = () => {
      const { width, height } = canvas.getBoundingClientRect()
      canvas.width = Math.max(1, Math.ceil(width / CELL))
      canvas.height = Math.max(1, Math.ceil(height / CELL))
      image = ctx.createImageData(canvas.width, canvas.height)
      columns = Math.ceil(canvas.width / STEP) + 2
      samples = new Float32Array(columns * (Math.ceil(canvas.height / STEP) + 2))
      draw()
    }

    const draw = () => {
      if (!image) return
      const { width, height } = canvas
      const data = image.data
      const t = time * SPEED
      const glow = cursor.strength
      const now = performance.now()
      // Each ring: its radius now and how much is left of it.
      const waves = rings.map((ring) => {
        const age = (now - ring.start) / 1000
        return { x: ring.x, y: ring.y, radius: age * RING_SPEED, left: 1 - (now - ring.start) / RING_LIFE }
      })
      // A color sweeping in: inside its front the new color, outside the old, and the front shoves like a ring.
      let front = -1
      if (sweep) {
        const progress = Math.min(1, (now - sweep.start) / RECOLOR_TIME)
        front = (1 - (1 - progress) ** 3) * sweep.reach
        waves.push({ x: sweep.x, y: sweep.y, radius: front, left: 1 - progress * 0.6 })
      }
      const [r, g, b] = sweep ? sweep.from : color
      const [nr, ng, nb] = sweep ? sweep.to : color
      const rows = samples.length / columns
      for (let row = 0; row < rows; row++)
        for (let col = 0; col < columns; col++) samples[row * columns + col] = fieldAt(col * STEP, row * STEP, t)
      // The field at any point, blended from the samples (clamped to the edges).
      const fieldNear = (x: number, y: number) => {
        const fx = Math.min(Math.max(x, 0), (columns - 2) * STEP) / STEP
        const fy = Math.min(Math.max(y, 0), (rows - 2) * STEP) / STEP
        const col = Math.floor(fx)
        const row = Math.floor(fy)
        const u = fx - col
        const v = fy - row
        const i0 = row * columns + col
        return mix(mix(samples[i0]!, samples[i0 + 1]!, u), mix(samples[i0 + columns]!, samples[i0 + columns + 1]!, u), v)
      }
      const fadeStart = height * (1 - fade)
      for (let y = 0; y < height; y++) {
        // Fully on above fadeStart, gone by the bottom.
        const shade = y < fadeStart ? 1 : 1 - ease(Math.min(1, (y - fadeStart) / (height * fade)))
        for (let x = 0; x < width; x++) {
          // Where this dot reads the field from: pushed around by the lens and the rings.
          let sx = x
          let sy = y
          let lift = 0
          let lit = 0
          if (glow > 0.01) {
            const dx = x - cursor.lensX
            const dy = y - cursor.lensY
            const distance = Math.sqrt(dx * dx + dy * dy)
            if (distance < GLOW_RADIUS) {
              const near = 1 - distance / GLOW_RADIUS
              const pull = near * near * glow
              // Reading from further out draws the shapes toward the cursor, like a lens.
              if (distance > 0.001) {
                sx += (dx / distance) * LENS * pull
                sy += (dy / distance) * LENS * pull
              }
              lift += GLOW * pull
              lit = pull
            }
          }
          for (const wave of waves) {
            const dx = x - wave.x
            const dy = y - wave.y
            const distance = Math.sqrt(dx * dx + dy * dy)
            const band = 1 - Math.abs(distance - wave.radius) / RING_WIDTH
            if (band <= 0 || distance < 0.001) continue
            const push = band * band * wave.left
            sx -= (dx / distance) * RING_SHOVE * push
            sy -= (dy / distance) * RING_SHOVE * push
            lift += RING_FILL * push
          }
          const level = (fieldNear(sx, sy) + lift) * shade
          const threshold = ORDER[(y & 3) * 4 + (x & 3)]!
          // Faint dots near the cursor light up toward full.
          const faint = HALO_ALPHA + (1 - HALO_ALPHA) * lit
          const alpha = level > threshold ? 255 : level > threshold - HALO ? 255 * faint * shade : 0
          const i = (y * width + x) * 4
          const swept = sweep !== null && (x - sweep.x) ** 2 + (y - sweep.y) ** 2 < front * front
          data[i] = swept ? nr : r
          data[i + 1] = swept ? ng : g
          data[i + 2] = swept ? nb : b
          data[i + 3] = alpha
        }
      }
      ctx.putImageData(image, 0, 0)
    }

    /** Whether the window is in front: see lib/windowFocus. */
    let focused = true
    const tick = (now: number) => {
      frame = focused ? requestAnimationFrame(tick) : 0
      if (!visible) return
      rings = rings.filter((ring) => now - ring.start < RING_LIFE)
      if (sweep && now - sweep.start >= RECOLOR_TIME) {
        color = sweep.to
        sweep = null
        draw()
      }
      const target = cursor.inside ? 1 : 0
      const lensMoving = Math.abs(cursor.lensX - cursor.x) + Math.abs(cursor.lensY - cursor.y) > 0.05
      const active =
        rings.length > 0 || sweep !== null || Math.abs(cursor.strength - target) > 0.01 || (cursor.strength > 0.01 && lensMoving)
      // Full frame rate while it's being played with; a calm rate at rest.
      if (!active && now - last < 1000 / FPS) return
      const elapsed = last ? Math.min(now - last, 100) : 0
      last = now
      cursor.strength += (target - cursor.strength) * 0.15
      cursor.lensX += (cursor.x - cursor.lensX) * 0.25
      cursor.lensY += (cursor.y - cursor.lensY) * 0.25
      // Still: no drift, only the answers to the pointer.
      if (still.matches && !active) return
      if (!still.matches) time += elapsed
      draw()
    }

    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return
      const box = canvas.getBoundingClientRect()
      const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom
      cursor.x = (event.clientX - box.left) / CELL
      cursor.y = (event.clientY - box.top) / CELL
      // Coming in, the lens starts where the cursor is instead of sliding over.
      if (inside && !cursor.inside) {
        cursor.lensX = cursor.x
        cursor.lensY = cursor.y
      }
      cursor.inside = inside
    }
    const onLeave = () => (cursor.inside = false)
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || still.matches) return
      if (event.target instanceof Element && event.target.closest(CONTROLS)) return
      const box = canvas.getBoundingClientRect()
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) return
      rings = [
        ...rings.slice(1 - MAX_RINGS),
        { x: (event.clientX - box.left) / CELL, y: (event.clientY - box.top) / CELL, start: performance.now() },
      ]
    }

    const sized = new ResizeObserver(resize)
    sized.observe(canvas)
    const seen = new IntersectionObserver(([entry]) => (visible = !!entry?.isIntersecting))
    seen.observe(canvas)
    // The theme changing changes the dot color.
    const themed = new MutationObserver(() => {
      color = readColor(canvas)
      draw()
    })
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
    recolor.current = () => {
      const to = readColor(canvas)
      const from = sweep ? sweep.to : color
      if (to.join() === from.join()) return
      if (still.matches || !image) {
        color = to
        sweep = null
        draw()
        return
      }
      color = from
      const x = canvas.width - RECOLOR_FROM / CELL
      const y = canvas.height - RECOLOR_FROM / CELL
      // Far enough to reach the opposite corner, past the front's own width.
      sweep = { from, to, x, y, reach: Math.hypot(x, y) + RING_WIDTH * 2, start: performance.now() }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerdown', onDown)
    document.addEventListener('pointerleave', onLeave)
    const watched = watchWindowFocus((now) => {
      focused = now
      if (!focused || frame) return
      // Picks up where it stopped.
      last = 0
      frame = requestAnimationFrame(tick)
    })
    focused = watched.focused
    frame = requestAnimationFrame(tick)
    return () => {
      watched.stop()
      cancelAnimationFrame(frame)
      sized.disconnect()
      seen.disconnect()
      themed.disconnect()
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerdown', onDown)
      document.removeEventListener('pointerleave', onLeave)
      recolor.current = null
    }
  }, [fade])

  // A new color sweeps in rather than switching at once (the canvas's style already has it by now).
  useEffect(() => {
    recolor.current?.()
  }, [dotColor])

  return (
    <canvas
      ref={ref}
      aria-hidden
      style={dotColor ? { color: dotColor } : undefined}
      className={cx('pointer-events-none block [image-rendering:pixelated]', className)}
    />
  )
}
