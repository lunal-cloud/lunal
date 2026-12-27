// Conveyor: two belts step past each other, agents one way and VM providers the
// other, one tile at a time. Each step settles a new pair in the lens, magnified and
// named in the caption between the belts. Hover holds the current pair.
for (const el of document.querySelectorAll<HTMLElement>('[data-conveyor]')) {
  const pairAgent = el.querySelector<HTMLElement>('[data-pair-agent]')!
  const pairVm = el.querySelector<HTMLElement>('[data-pair-vm]')!
  const belts = [...el.querySelectorAll<HTMLElement>('[data-belt]')].map((belt) => {
    const track = belt.querySelector<HTMLElement>('.conveyor-track')!
    const tiles = [...track.querySelectorAll<HTMLElement>('.conveyor-tile')]
    const count = new Set(tiles.map((t) => t.dataset.index)).size
    return {
      belt,
      track,
      tiles,
      count,
      dir: Number(belt.dataset.direction), // -1 moves left, 1 moves right
      at: count, // track index of the tile in the lens (start of the second copy)
      pitch: 0,
      origin: 0,
      label: belt.dataset.belt === 'agent' ? pairAgent : pairVm,
    }
  })
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const MOVE = 600
  const DWELL = 1400
  let visible = false
  let frame = 0
  let timer = 0

  const measure = () => {
    for (const b of belts) {
      // Computed sizes keep fractions; offsetLeft rounds, and the error would add
      // up over every tile before the lens (e.g. with a 14px browser font size).
      const tile = parseFloat(getComputedStyle(b.tiles[0]!).width)
      b.pitch = tile + parseFloat(getComputedStyle(b.track).columnGap)
      b.origin = (parseFloat(getComputedStyle(b.belt).width) - tile) / 2
    }
  }

  // Both rows and the caption share one position. Only the two tiles passing
  // through the lens need to change scale, opacity and outline.
  const draw = (progress: number) => {
    const incoming = progress >= 0.5
    const fade = Math.min(1, Math.abs(progress - 0.5) * 2.6)
    for (const b of belts) {
      const next = b.at - b.dir
      const x = b.origin - (b.at - b.dir * progress) * b.pitch
      b.track.style.transform = `translate3d(${x}px,0,0)`
      b.tiles[b.at]!.style.setProperty('--p', String(1 - progress))
      b.tiles[next]!.style.setProperty('--p', String(progress))

      // Bring each new name in from its corresponding row.
      // The fixed middle word stays put even for very different name lengths.
      const tile = b.tiles[incoming ? next : b.at]!
      const name = tile.querySelector('.conveyor-name')!.textContent
      if (b.label.textContent !== name) b.label.textContent = name
      b.label.style.opacity = String(fade)
      b.label.style.transform = `translateY(${b.dir * (incoming ? 1 : -1) * (1 - fade) * 9}px)`
    }
  }

  const schedule = () => {
    clearTimeout(timer)
    if (visible && !motion.matches && !frame) timer = window.setTimeout(step, DWELL)
  }

  const step = () => {
    const start = performance.now()
    const tick = (now: number) => {
      const t = Math.max(0, Math.min(1, (now - start) / MOVE))
      // A short acceleration and a longer, soft landing with zero end velocity.
      draw(1 - (1 - t) ** 4 * (1 + 4 * t))
      if (t < 1) {
        frame = requestAnimationFrame(tick)
        return
      }
      for (const b of belts) {
        b.at -= b.dir
        // Rebase on an identical copy between steps, before the next paint.
        b.tiles[b.at]!.style.removeProperty('--p')
        b.at = b.count + (b.at % b.count)
      }
      frame = 0
      draw(0)
      schedule()
    }
    frame = requestAnimationFrame(tick)
  }

  const reset = () => {
    cancelAnimationFrame(frame)
    frame = 0
    measure()
    draw(0)
    schedule()
  }
  const ro = new ResizeObserver(reset)
  ro.observe(el)
  const io = new IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting
    schedule()
  })
  io.observe(el)
  motion.addEventListener('change', reset)
  reset()
}
