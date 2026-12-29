// What the feature scenes share. Each is drawn in its finished state, so it
// reads without JavaScript or with reduced motion; otherwise it's rewound on
// load and plays once it's seen. After that it's the visitor's to click.
export const moving = !matchMedia('(prefers-reduced-motion: reduce)').matches

export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Runs `play` once, when the scene is well into view. */
export function whenSeen(scene: Element, play: () => void) {
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      play()
    },
    { threshold: 0.35 },
  )
  observer.observe(scene)
}

/** An element with a class and text (never HTML). */
export function el(tag: string, className = '', text = '') {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

/** Shows a part that was waiting. An agent's step spins for a moment first. */
export function appear(part: Element) {
  part.classList.add('shown')
  // Then it's an ordinary part, so it doesn't enter again when its chat reopens.
  setTimeout(() => part.classList.contains('shown') && part.classList.remove('later', 'shown'), 700)
  if (!moving || !part.matches('.fw-steps li')) return
  part.classList.add('busy')
  setTimeout(() => part.classList.remove('busy'), 520)
}

/** Hides `parts`, then shows them one after another. */
export async function reveal(parts: Element[], gap = 650, each = () => {}) {
  if (!moving) return each()
  for (const part of parts) part.classList.add('later')
  for (const part of parts) {
    await wait(gap)
    appear(part)
    each()
  }
}
