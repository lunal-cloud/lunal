import { watchWindowFocus } from '@/lib/windowFocus'
import { useEffect, useRef, type RefObject } from 'react'
import { cx } from '@/components/ui/cx'
import { CHIMNEY_SIZE, createSanta, SANTA_SIZE, SEAT, TEAM_HEIGHT, teamWidth } from '@/components/ui/santa'

/*
 * Christmas behind a page: snow falls on a clear background and settles on top
 * of a box in it (`landing`), and Santa's sleigh flies in and lands there, by a
 * chimney. Pick him up and drop him down it: he delivers, climbs out, hops back
 * and flies on to come round again. A click on him only sends him round. It's
 * behind the page's content, so the box itself hides what falls past its top
 * edge (it's in front only while he's carried). Snow blows away from the
 * cursor. With reduced motion it's a still picture: snowed on, Santa parked.
 */

/** One pixel of the drawing, in CSS pixels. On a narrow box Santa's are smaller. */
const PIXEL = 2.5
const NARROW = 480
/** Page area per flake, and the most there are. */
const FLAKE_AREA = 3600
const MAX_FLAKES = 380
/** Flakes nearer than this land on the box; the rest are behind it. */
const NEAR = 0.5
/** The most snow on the box (CSS pixels), and what a flake adds (area). */
const DEEPEST = 17
const FLAKE_SNOW = 30
/** The box's corner radius: the snow follows it. */
const CORNER = 16
/** From the box's right edge to the chimney, and from it to the reindeer. */
const CHIMNEY_INSET = 26
const CHIMNEY_GAP = 44
/** How near the chimney (CSS pixels, from its middle) he can be dropped. */
const DROP_REACH = 46
/** Moved less than this, a press on him is a click. */
const CLICK_SLOP = 5
const WIND_REACH = 110

// Santa's times, in ms.
const FIRST_WAIT = 1800
const AGAIN_WAIT = 2600
const FLIGHT = 5200
const SLIDE = 2200
const LEAVE = 3000
/** He waves on landing, then now and then. */
const WAVE_EVERY = 9000
const WAVE_FOR = 2100

// Out of the sleigh, in ms: over the chimney, down it, in there, up again, and hopping back.
const OVER = 200
const DOWN = 420
const INSIDE = 400
const RISE = 900
const UP = 2300
const HOP = 1200
/** Then he's off. */
const OFF_AFTER = 1800

/** Points at the chimney from when he touches down until he's been in it. */
const ARROW = ['..GGG..', '..GGG..', '..GGG..', 'GGGGGGG', '.GGGGG.', '..GGG..', '...G...']

interface Flake {
  x: number
  y: number
  /** 0 far … 1 near: its size, speed and brightness. */
  near: number
  phase: number
  push: number
  star: boolean
}
interface Spark {
  x: number
  y: number
  vx: number
  vy: number
  born: number
  life: number
  color: string
}
type Stage = 'wait' | 'flight' | 'slide' | 'parked' | 'leave'
type Point = [number, number]
/** Where he is while the sleigh is parked: his hat's top left, from where he set out. */
type Rider = { at: 'seat' | 'held' | 'over' | 'down' | 'inside' | 'up' | 'hop'; since: number; x: number; y: number }

const COLORS = {
  dark: { flake: '#ffffff', far: 0.28, top: '#ffffff', snow: '#dde6f2', shade: '#b4c2d8' },
  // White on white isn't seen: the snow is a cool gray-blue there.
  light: { flake: '#a9bbd3', far: 0.4, top: '#bccbdf', snow: '#e9f0f8', shade: '#d3dfed' },
}

const GIFTS = ['#dc2f41', '#f4bf45', '#2f8f5b', '#f4bf45', '#dc2f41', '#8fb4e8']

/** The snow on the box, kept while the app is open: 0…1 of its deepest at each of these points along it. */
const settled = new Float32Array(240)

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const out = (t: number) => 1 - (1 - t) ** 3
/** Slow at both ends. */
const ease = (t: number) => t * t * (3 - 2 * t)

/** A point on a cubic curve, and the slope there. */
const along = ([a, b, c, d]: [Point, Point, Point, Point], t: number) => {
  const u = 1 - t
  const at = (i: 0 | 1) => u * u * u * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t * t * t * d[i]
  const slope = (i: 0 | 1) => 3 * u * u * (b[i] - a[i]) + 6 * u * t * (c[i] - b[i]) + 3 * t * t * (d[i] - c[i])
  return { x: at(0), y: at(1), angle: Math.atan2(slope(1), slope(0)) }
}

/** How deep the snow can get at each point: uneven, and nothing at the ends. */
const limits = Float32Array.from(settled, (_, i) => {
  const t = i / (settled.length - 1)
  const uneven = 0.74 + 0.15 * Math.sin(i * 0.085 + 1) + 0.11 * Math.sin(i * 0.23 + 2)
  return uneven * Math.min(1, Math.sqrt(Math.min(t, 1 - t) * 14))
})

export default function SnowField({
  landing,
  onDelivered,
  paused = false,
  className,
}: {
  landing: RefObject<HTMLElement | null>
  /** Santa was dropped down the chimney, and is in. */
  onDelivered?: () => void
  /** Santa stands still, wherever he is; the snow keeps falling. */
  paused?: boolean
  className?: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  // The latest one, without starting the scene over when it changes.
  const onDeliveredRef = useRef(onDelivered)
  const pausedRef = useRef(paused)
  useEffect(() => {
    onDeliveredRef.current = onDelivered
    pausedRef.current = paused
  }, [onDelivered, paused])

  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const still = window.matchMedia('(prefers-reduced-motion: reduce)')
    const isDark = () => document.documentElement.classList.contains('dark')
    let colors = isDark() ? COLORS.dark : COLORS.light
    let art = createSanta(isDark())
    let width = 0
    let height = 0
    let scale = 1
    let flakes: Flake[] = []
    let sparks: Spark[] = []
    let frame = 0
    let last = 0
    let visible = true
    let stage: Stage = 'wait'
    /** How long he's been paused in all: his clock is behind the snow's by that. */
    let pausedFor = 0
    const santaNow = () => performance.now() - pausedFor
    let stageStart = santaNow()
    let wait = FIRST_WAIT
    const cursor = { x: -1e4, y: -1e4 }
    let rider: Rider = { at: 'seat', since: 0, x: 0, y: 0 }
    /** Been down it this time, and when he sat down again: he's off a little later. */
    let cameBack = false
    let doneAt = 0
    /** The pointer that has him, where on him, where it started, and how he swings from it. */
    let grab: { id: number; dx: number; dy: number; x: number; y: number; moved: boolean; swing: number; lastX: number } | null = null
    /** Where he can be picked up: null while he can't. */
    let hit: { x: number; y: number; width: number; height: number } | null = null

    const newFlake = (y: number): Flake => ({
      x: Math.random() * width,
      y,
      near: Math.random(),
      phase: Math.random() * Math.PI * 2,
      push: 0,
      star: Math.random() < 0.12,
    })

    /** The box, in the canvas's own coordinates. */
    const boxNow = () => {
      const box = landing.current?.getBoundingClientRect()
      if (!box?.width) return null
      const own = canvas.getBoundingClientRect()
      return { left: box.left - own.left, top: box.top - own.top, width: box.width, height: box.height }
    }
    type Box = NonNullable<ReturnType<typeof boxNow>>

    /** How far under its top the box's edge is, `x` in from its left: its corners are round. */
    const edge = (box: Box, x: number) => {
      const inside = Math.min(x, box.width - x)
      return inside >= CORNER ? 0 : CORNER - Math.sqrt(Math.max(0, CORNER ** 2 - (CORNER - Math.max(0, inside)) ** 2))
    }
    const depth = (box: Box, x: number) =>
      settled[clamp(Math.round((x / box.width) * (settled.length - 1)), 0, settled.length - 1)]! * DEEPEST

    const settle = (box: Box, x: number) => {
      const middle = Math.round((x / box.width) * (settled.length - 1))
      const each = FLAKE_SNOW / (box.width / settled.length) / DEEPEST / 9
      for (let i = middle - 4; i <= middle + 4; i++) {
        if (i < 0 || i >= settled.length) continue
        settled[i] = Math.min(limits[i]!, settled[i]! + each * (1.8 - Math.abs(i - middle) * 0.36))
      }
    }
    /** Steep snow slides down to its sides. */
    const smooth = () => {
      for (let i = 1; i < settled.length; i++) {
        const gap = settled[i]! - settled[i - 1]!
        if (Math.abs(gap) < 0.12) continue
        settled[i]! -= gap * 0.1
        settled[i - 1]! += gap * 0.1
      }
    }

    const puff = (x: number, y: number, count: number) => {
      for (let i = 0; i < count; i++)
        sparks.push({
          x: x + (Math.random() - 0.5) * 24,
          y,
          vx: (Math.random() - 0.35) * 110,
          vy: -Math.random() * 90 - 15,
          born: performance.now(),
          life: 450 + Math.random() * 450,
          color: colors.flake,
        })
    }

    const go = (next: Stage, now: number) => {
      stage = next
      stageStart = now
    }

    /** Sizes and places on this box: Santa's are smaller and he has only one reindeer on a narrow one. */
    const places = (box: Box) => {
      const narrow = box.width < NARROW
      const size = narrow ? PIXEL * 0.6 : PIXEL
      const pairs = narrow ? 0 : 2
      const long = teamWidth(pairs) * size
      const chimney = {
        x: box.left + box.width - CHIMNEY_INSET * (size / PIXEL) - CHIMNEY_SIZE.width * size,
        top: box.top - CHIMNEY_SIZE.height * size,
        width: CHIMNEY_SIZE.width * size,
      }
      const home = chimney.x - CHIMNEY_GAP * (size / PIXEL) - long
      // The runners sink into the snow a little.
      const from = home - box.left
      const snow = (depth(box, from + long * 0.1) + depth(box, from + long * 0.35) + depth(box, from + long * 0.7)) / 3
      return { size, pairs, long, chimney, home, ground: box.top - Math.max(0, snow - size * 1.2) }
    }
    type Places = ReturnType<typeof places>

    /** Where the sleigh is (its runners' left end), moving on to its next stage when it's time. */
    const teamNow = (
      { long, home, ground }: Places,
      box: Box,
      now: number,
    ): { x: number; y: number; angle: number; flying: boolean; gait?: number } | null => {
      const age = now - stageStart
      const slideFrom = home - Math.min(90, box.width * 0.14)

      if (stage === 'wait') {
        if (age > wait) go('flight', now)
        return null
      }
      if (stage === 'flight') {
        const t = Math.min(1, age / FLIGHT)
        // Level by the time he touches down, and at the speed the slide starts with: no bump, no stop between them.
        const level = Math.max(160, width * 0.25)
        const touchdown = (((2 * (home - slideFrom)) / SLIDE) * FLIGHT) / (3 * level)
        const at = along(
          [
            [-long - 40, height * 0.16],
            [width * 0.3 - long * 0.3, -height * 0.06],
            [slideFrom - level, ground],
            [slideFrom, ground],
          ],
          t + (1 - touchdown) * (t - t * t),
        )
        if (t === 1) {
          puff(slideFrom + long * 0.35, ground, 8)
          // From when he touched down, not from this frame, or he'd stand still for a moment.
          go('slide', Math.max(stageStart + FLIGHT, now - 50))
        }
        // Up and down with the gallop, less as he comes in, and level as he touches down.
        const low = clamp((ground - at.y) / 90, 0, 1)
        return { x: at.x, y: at.y + Math.sin(now / 210) * 5 * low, angle: at.angle * 0.4 * low, flying: true }
      }
      if (stage === 'slide') {
        const t = Math.min(1, age / SLIDE)
        const x = mix(slideFrom, home, t * (2 - t))
        // Less and less snow thrown up, and slower and slower steps, as he comes to a stop.
        if (Math.random() < 0.7 * (1 - t) ** 1.5) puff(x + long * 0.3, ground, 1)
        if (t === 1) {
          rider = { at: 'seat', since: now, x: 0, y: 0 }
          doneAt = 0
          go('parked', now)
        }
        return { x, y: ground, angle: 0, flying: t < 0.85, gait: stageStart + SLIDE * (t - (t * t) / 2) }
      }
      if (stage === 'parked') {
        if (doneAt && rider.at === 'seat' && now - doneAt > OFF_AFTER) go('leave', now)
        return { x: home, y: ground, angle: 0, flying: false }
      }

      const t = Math.min(1, age / LEAVE)
      const at = along(
        [
          [home, ground],
          [home + 90, ground - 60],
          [width * 0.8, height * 0.16],
          [width + 60, -height * 0.14],
        ],
        t ** 1.6,
      )
      if (t === 1) {
        wait = AGAIN_WAIT
        go('wait', now)
      }
      return { x: at.x, y: at.y, angle: at.angle * 0.4 * clamp((ground - at.y) / 60, 0, 1), flying: true }
    }

    const smoke = (chimney: Places['chimney']) =>
      sparks.push({
        x: chimney.x + chimney.width * (0.35 + Math.random() * 0.3),
        y: chimney.top - 4,
        vx: 4 + Math.random() * 10,
        // Slower and slower: it's pulled down like the rest.
        vy: -70 - Math.random() * 40,
        born: performance.now(),
        life: 700 + Math.random() * 500,
        color: colors.shade,
      })

    /** Where he is out of the sleigh, moving on by himself once he's let go. Null: in it, or out of sight. */
    const riderNow = ({ size, chimney, home, ground }: Places, now: number) => {
      const seat = { x: home + SEAT.x * size, y: ground - (TEAM_HEIGHT - SEAT.y) * size }
      const middle = chimney.x + (chimney.width - SANTA_SIZE.width * size) / 2
      const above = chimney.top - SANTA_SIZE.height * size
      const hidden = chimney.top + 4 * size
      const age = now - rider.since
      const next = (at: Rider['at'], x = 0, y = 0) => {
        rider = { at, since: now, x, y }
      }
      switch (rider.at) {
        case 'seat':
          return null
        case 'held': {
          if (!grab) return null
          const x = cursor.x - grab.dx
          // Swings behind the hand, held by the hat.
          grab.swing = mix(grab.swing, clamp((cursor.x - grab.lastX) * 0.05, -0.6, 0.6), 0.18)
          grab.lastX = cursor.x
          return { x, y: cursor.y - grab.dy, angle: grab.swing, wave: true }
        }
        case 'over': {
          const t = out(Math.min(1, age / OVER))
          const at = { x: mix(rider.x, middle, t), y: mix(rider.y, Math.min(rider.y, above), t) }
          if (t === 1) next('down', middle, at.y)
          return { ...at, angle: 0, wave: false }
        }
        case 'down': {
          const t = Math.min(1, age / DOWN)
          if (t === 1) {
            next('inside')
            cameBack = true
            onDeliveredRef.current?.()
            // A burst of everything Christmas out of the top.
            for (let i = 0; i < 46; i++)
              sparks.push({
                x: chimney.x + chimney.width * (0.25 + Math.random() * 0.5),
                y: chimney.top,
                vx: (Math.random() - 0.5) * 150,
                vy: -70 - Math.random() * 130,
                born: performance.now(),
                life: 800 + Math.random() * 800,
                color: GIFTS[Math.floor(Math.random() * GIFTS.length)]!,
              })
          }
          return { x: middle, y: mix(rider.y, hidden, t * t), angle: 0, wave: false }
        }
        case 'inside':
          if (Math.random() < 0.3) smoke(chimney)
          if (age > INSIDE) next('up')
          return null
        case 'up': {
          // Out as far as his belt, then a wave.
          const y = mix(hidden, chimney.top - 14 * size, ease(Math.min(1, age / RISE)))
          if (age > UP) next('hop', middle, y)
          return { x: middle, y, angle: 0, wave: age > RISE && age < UP - 250 }
        }
        case 'hop': {
          const t = Math.min(1, age / HOP)
          // Up before across, so his boots are out of the chimney before he's off to the side.
          const s = ease(t)
          const high = Math.max(60, Math.abs(rider.x - seat.x) * 0.22)
          if (t === 1) {
            next('seat')
            puff(seat.x + 16, ground, 8)
            if (cameBack) doneAt = now
            cameBack = false
          }
          return { x: mix(rider.x, seat.x, s * s), y: mix(rider.y, seat.y, s) - Math.sin(s * Math.PI) * high, angle: 0, wave: false }
        }
      }
    }

    const drawFlake = (flake: Flake) => {
      const size = flake.near < NEAR ? 2 : PIXEL + flake.near * 0.8
      ctx.globalAlpha = mix(colors.far, 0.95, flake.near)
      const { x, y } = flake
      if (flake.star && flake.near > 0.6) {
        // A bigger one: four pixels around one.
        ctx.fillRect(x - size, y, size * 3, size)
        ctx.fillRect(x, y - size, size, size * 3)
      } else ctx.fillRect(x, y, size, size)
    }

    /** The snow on the box, in columns of pixels: bright on top, shaded where it lies on the box. */
    const drawSettled = (box: Box, inFront: boolean) => {
      const columns = Math.floor(box.width / PIXEL)
      // Each column starts and ends on a device pixel, so no seams show between them.
      const at = (i: number) => Math.round((box.left + (i * box.width) / columns) * scale) / scale
      for (let i = 0; i < columns; i++) {
        const left = at(i)
        const wide = at(i + 1) - left
        const x = ((i + 0.5) * box.width) / columns
        const tall = Math.round(depth(box, x) / PIXEL) * PIXEL
        if (tall < PIXEL) continue
        const under = edge(box, x)
        const base = box.top + under
        // Down behind the box's round corner, not past it.
        ctx.fillStyle = colors.shade
        ctx.fillRect(left, base - PIXEL, wide, PIXEL + (inFront ? 0 : Math.min(3, CORNER - under)))
        ctx.fillStyle = colors.snow
        if (tall > PIXEL) ctx.fillRect(left, base - tall, wide, tall - PIXEL)
        ctx.fillStyle = colors.top
        ctx.fillRect(left, base - tall, wide, PIXEL)
      }
    }

    const draw = (now: number) => {
      const box = boxNow()
      ctx.setTransform(scale, 0, 0, scale, 0, 0)
      ctx.clearRect(0, 0, width, height)
      // In front of the page only while he's out of the sleigh, so he's never lost behind the box.
      const inFront = stage === 'parked' && rider.at !== 'seat'
      canvas.style.zIndex = inFront ? '20' : ''
      const covered = (flake: Flake) =>
        inFront &&
        !!box &&
        flake.x > box.left - 8 &&
        flake.x < box.left + box.width &&
        flake.y > box.top - 4 &&
        flake.y < box.top + box.height
      ctx.fillStyle = colors.flake
      for (const flake of flakes) if (flake.near < NEAR && !covered(flake)) drawFlake(flake)
      ctx.globalAlpha = 1

      hit = null
      if (box) {
        const place = places(box)
        const { size, pairs, long, chimney } = place
        const team = teamNow(place, box, now)
        const moving = stage === 'parked' ? riderNow(place, now) : null
        // Just sat down: the sleigh draws him from here on.
        const out = rider.at === 'seat' ? null : moving
        // Coming down into the sleigh he's behind its side already, or his legs would vanish as he sits.
        const boarding = out && rider.at === 'hop' && now - rider.since > HOP / 2 ? out : null
        /** Draws at (x, y) in the drawing's own pixels, on whole device pixels so they stay even. */
        const at = (x: number, y: number, angle: number, paint: () => void, turn = 0) => {
          ctx.save()
          ctx.translate(Math.round((x + turn) * scale) / scale, Math.round(y * scale) / scale)
          ctx.rotate(angle)
          ctx.scale(size, size)
          ctx.translate(-turn / size, 0)
          paint()
          ctx.restore()
        }
        const drawTeam = () => {
          if (!team) return
          const seated = stage !== 'parked' || rider.at === 'seat'
          const waving = stage === 'parked' && (now - stageStart) % WAVE_EVERY < WAVE_FOR
          at(
            team.x,
            team.y,
            team.angle,
            () =>
              art.team(ctx, {
                pairs,
                flying: team.flying,
                rider: seated ? (waving ? 'wave' : 'reins') : boarding ? 'none' : null,
                riderAt: boarding ? { x: (boarding.x - team.x) / size, y: (boarding.y - team.y) / size } : undefined,
                time: team.gait ?? now,
              }),
            long / 2,
          )
        }
        const drawRider = () => {
          if (out && !boarding)
            at(out.x, out.y, out.angle, () => art.santa(ctx, out.wave ? 'wave' : 'none', now), (SANTA_SIZE.width * size) / 2)
        }
        const drawChimney = () => at(chimney.x, box.top, 0, () => art.chimney(ctx))
        // In it he's behind its front, until his boots are out; flying off, the sleigh passes before it.
        const climbing = rider.at === 'hop' && cameBack && !!out && out.y + SANTA_SIZE.height * size > chimney.top + 2 * size
        const behind = rider.at === 'down' || rider.at === 'up' || climbing
        if (stage !== 'leave') drawTeam()
        if (behind) drawRider()
        drawChimney()
        if (stage === 'leave') drawTeam()
        if (!behind) drawRider()

        if (stage === 'parked' && rider.at === 'seat' && !doneAt)
          hit = {
            x: place.home + SEAT.x * size - 4,
            y: place.ground - TEAM_HEIGHT * size - 4,
            width: SANTA_SIZE.width * size + 14,
            height: 18 * size,
          }
        if (!still.matches && Math.random() < 0.035) smoke(chimney)
        const waiting = stage === 'parked' && (rider.at === 'held' || (rider.at === 'seat' && !doneAt))
        if (!still.matches && (stage === 'slide' || waiting)) {
          ctx.globalAlpha = stage === 'slide' ? Math.min(1, (now - stageStart) / 300) : 1
          const lift = Math.round(Math.sin(now / 260) * 2)
          at(chimney.x + chimney.width / 2 - 3.5 * size, chimney.top + (lift - 12) * size, 0, () => {
            ctx.fillStyle = '#f4bf45'
            ARROW.forEach((row, y) => [...row].forEach((letter, x) => letter === 'G' && ctx.fillRect(x, y, 1, 1)))
          })
          ctx.globalAlpha = 1
        }
        if (team && (stage === 'flight' || stage === 'leave') && Math.random() < 0.5)
          sparks.push({
            x: team.x + Math.random() * 20,
            y: team.y - Math.random() * 16,
            vx: -20 - Math.random() * 30,
            vy: 10 + Math.random() * 25,
            born: performance.now(),
            life: 700 + Math.random() * 700,
            color: Math.random() < 0.6 ? '#f4bf45' : colors.flake,
          })
        drawSettled(box, inFront)
      }

      ctx.fillStyle = colors.flake
      for (const flake of flakes) if (flake.near >= NEAR && !covered(flake)) drawFlake(flake)
      for (const spark of sparks) {
        ctx.globalAlpha = clamp(1 - (performance.now() - spark.born) / spark.life, 0, 1)
        ctx.fillStyle = spark.color
        ctx.fillRect(spark.x, spark.y, PIXEL, PIXEL)
      }
      ctx.globalAlpha = 1
      return box
    }

    const move = (box: Box | null, seconds: number, now: number) => {
      const wind = Math.sin(now / 7000) * 14
      flakes.forEach((flake, index) => {
        const dx = flake.x - cursor.x
        const distance = Math.hypot(dx, flake.y - cursor.y)
        if (distance < WIND_REACH) flake.push += Math.sign(dx || 1) * (1 - distance / WIND_REACH) * 420 * seconds
        flake.push *= 1 - Math.min(1, seconds * 2.2)
        flake.x += (wind * flake.near + Math.sin(now / 900 + flake.phase) * 12 + flake.push) * seconds
        const before = flake.y
        flake.y += mix(24, 82, flake.near) * seconds
        if (flake.x < -10) flake.x += width + 20
        else if (flake.x > width + 10) flake.x -= width + 20
        if (box && flake.near >= NEAR) {
          const x = flake.x - box.left
          if (x > 0 && x < box.width) {
            const surface = box.top + edge(box, x) - depth(box, x)
            if (before <= surface + 4 && flake.y >= surface) {
              settle(box, x)
              flakes[index] = newFlake(-8)
              return
            }
          }
        }
        if (flake.y > height + 8) flakes[index] = newFlake(-8)
      })
      for (const spark of sparks) {
        spark.x += spark.vx * seconds
        spark.y += spark.vy * seconds
        spark.vy += 190 * seconds
      }
      sparks = sparks.filter((spark) => now - spark.born < spark.life)
      smooth()
    }

    /** Without motion: snowed on, and Santa where he'd have stopped. */
    const drawStill = () => {
      settled.set(limits)
      stage = 'parked'
      stageStart = 0
      draw(WAVE_FOR)
    }

    /** Whether the window is in front: see lib/windowFocus. */
    let focused = true
    const tick = (now: number) => {
      frame = focused ? requestAnimationFrame(tick) : 0
      if (pausedRef.current && last) pausedFor += now - last
      if (!visible || still.matches) {
        last = now
        return
      }
      const seconds = last ? Math.min(now - last, 50) / 1000 : 0
      last = now
      move(draw(now - pausedFor), seconds, now)
    }

    const resize = () => {
      const box = canvas.getBoundingClientRect()
      const grown = width ? box.width / width : 1
      width = box.width
      height = box.height
      scale = Math.min(window.devicePixelRatio || 1, 2)
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      const count = Math.min(MAX_FLAKES, Math.round((width * height) / FLAKE_AREA))
      for (const flake of flakes) flake.x *= grown
      flakes = flakes.slice(0, count)
      // All over the page from the start.
      while (flakes.length < count) flakes.push(newFlake(Math.random() * height))
      if (still.matches) drawStill()
      else draw(santaNow())
    }

    const place = (event: PointerEvent) => {
      const box = canvas.getBoundingClientRect()
      cursor.x = event.clientX - box.left
      cursor.y = event.clientY - box.top
    }
    /** On Santa, with nothing of the page's over him there: only what holds the box, or the row beside it. */
    const onSanta = (event: PointerEvent) => {
      const box = landing.current
      const target = event.target
      if (!hit || !box || still.matches || !(target instanceof Element)) return false
      if (!target.contains(box) && target !== box.previousElementSibling) return false
      return cursor.x > hit.x && cursor.x < hit.x + hit.width && cursor.y > hit.y && cursor.y < hit.y + hit.height
    }
    const setCursor = (value: '' | 'grab' | 'grabbing') => {
      if (document.body.style.cursor !== value) document.body.style.cursor = value
    }

    const onMove = (event: PointerEvent) => {
      if (grab) {
        if (event.pointerId !== grab.id) return
        place(event)
        if (!grab.moved && Math.hypot(event.clientX - grab.x, event.clientY - grab.y) > CLICK_SLOP) {
          grab.moved = true
          rider = { at: 'held', since: santaNow(), x: 0, y: 0 }
        }
        return
      }
      if (event.pointerType === 'touch') return
      place(event)
      setCursor(onSanta(event) ? 'grab' : '')
    }
    const onLeave = () => {
      if (grab) return
      cursor.x = cursor.y = -1e4
      setCursor('')
    }
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || grab) return
      place(event)
      if (!onSanta(event) || !hit) {
        // A tap leaves no cursor behind for the snow to blow from.
        if (event.pointerType === 'touch') onLeave()
        return
      }
      grab = {
        id: event.pointerId,
        dx: cursor.x - hit.x - 4,
        dy: cursor.y - hit.y - 4,
        x: event.clientX,
        y: event.clientY,
        moved: false,
        swing: 0,
        lastX: cursor.x,
      }
      // The pointer stays his over the text box too, with its own cursor.
      ;(event.target as Element).setPointerCapture(event.pointerId)
      setCursor('grabbing')
    }
    const onUp = (event: PointerEvent) => {
      if (!grab || event.pointerId !== grab.id) return
      const { moved, dx, dy } = grab
      const now = santaNow()
      grab = null
      setCursor('')
      const box = boxNow()
      if (box && stage === 'parked') {
        const { size, chimney, home, ground } = places(box)
        if (!moved) {
          if (event.type === 'pointerup') {
            puff(home + 40, ground, 18)
            go('leave', now)
          }
        } else {
          const x = cursor.x - dx
          const y = cursor.y - dy
          const near = Math.abs(x + (SANTA_SIZE.width * size) / 2 - (chimney.x + chimney.width / 2)) < DROP_REACH && y < box.top
          rider = { at: near ? 'over' : 'hop', since: now, x, y }
        }
      }
      if (event.pointerType === 'touch') onLeave()
    }
    /** Carrying him isn't scrolling the page, nor leaving the text box. */
    const keep = (event: Event) => {
      if (grab) event.preventDefault()
    }

    const sized = new ResizeObserver(resize)
    sized.observe(canvas)
    if (landing.current) sized.observe(landing.current)
    const seen = new IntersectionObserver(([entry]) => (visible = !!entry?.isIntersecting))
    seen.observe(canvas)
    const themed = new MutationObserver(() => {
      const next = isDark() ? COLORS.dark : COLORS.light
      if (next === colors) return
      colors = next
      art = createSanta(isDark())
      if (still.matches) drawStill()
    })
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    still.addEventListener('change', resize)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    window.addEventListener('touchstart', keep, { passive: false })
    window.addEventListener('mousedown', keep)
    document.addEventListener('pointerleave', onLeave)
    const watched = watchWindowFocus((now) => {
      focused = now
      if (!focused || frame) return
      // Picks up where it stopped.
      if (last) pausedFor += performance.now() - last
      last = performance.now()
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
      still.removeEventListener('change', resize)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('touchstart', keep)
      window.removeEventListener('mousedown', keep)
      setCursor('')
      document.removeEventListener('pointerleave', onLeave)
    }
  }, [landing])

  return <canvas ref={ref} aria-hidden className={cx('pointer-events-none block', className)} />
}
