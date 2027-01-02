/*
 * The sounds for agents: a small bell, made here rather than loaded. Once: an
 * agent is done. Twice: it needs the user.
 */

/** The bell's tones: how far above the note, how loud, how long each rings (seconds). */
const TONES = [
  { ratio: 1, level: 0.16, ring: 0.9 },
  { ratio: 2.76, level: 0.05, ring: 0.35 },
  { ratio: 5.4, level: 0.02, ring: 0.12 },
]
const NOTE_HZ = 1760
/** Between the two of a double ting (seconds). */
const GAP = 0.17

let context: AudioContext | null = null
let playing = 0

/** Gets sound ready. Browsers only allow it once the page was clicked or typed in, so call it then. */
export const unlockTing = async () => {
  if (context) return
  context = new AudioContext()
  await context.resume()
  // Idle, it would hold on to the speakers.
  if (!playing) await context.suspend()
}

export const ting = async (times: 1 | 2) => {
  const audio = context
  if (!audio) return
  playing++
  try {
    await audio.resume()
    const start = audio.currentTime + 0.03
    await Promise.all(
      Array.from({ length: times }, (_, i) => start + i * GAP).flatMap((at) =>
        TONES.map(({ ratio, level, ring }) => {
          const tone = audio.createOscillator()
          const volume = audio.createGain()
          tone.frequency.value = NOTE_HZ * ratio
          volume.gain.setValueAtTime(0, at)
          volume.gain.linearRampToValueAtTime(level, at + 0.004)
          volume.gain.exponentialRampToValueAtTime(0.0001, at + ring)
          tone.connect(volume).connect(audio.destination)
          tone.start(at)
          tone.stop(at + ring)
          return new Promise((done) => (tone.onended = done))
        }),
      ),
    )
  } finally {
    if (!--playing) await audio.suspend()
  }
}
