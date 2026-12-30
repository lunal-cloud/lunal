/*
 * The Linux desktop's server (KasmVNC, so RFB) asks the viewer three things
 * before it says anything of the screen: the version it speaks, how it signs
 * in, and whether it shares. Far away, that's a second or two of nothing but
 * waiting. The viewer always answers the same, so the answers are given here
 * the moment they're asked for; the browser gets all of what the server said
 * at once, and its own answers, when they come, go no further.
 */

const bytes = (...values: number[]) => Buffer.from(values)
const VERSION = Buffer.from('RFB 003.008\n')
/** What the server says, and the viewer's answer. No password is asked for: it's in the request (desktop-access.ts in core). */
const TALK = [
  { said: VERSION, answer: VERSION },
  { said: bytes(1, 1), answer: bytes(1) },
  { said: bytes(0, 0, 0, 0), answer: bytes(1) },
]

type Data = string | ArrayBuffer | Uint8Array
const same = (data: Data, expected: Buffer) =>
  typeof data !== 'string' &&
  data.byteLength === expected.length &&
  expected.equals(data instanceof Uint8Array ? data : new Uint8Array(data))

export const headStart = (answer: (data: Uint8Array<ArrayBuffer>) => void) => {
  /** How many answers were given here, and how many of the browser's own have come since. */
  let given = 0
  let dropped = 0
  /** Until the server says something else than what's expected: another kind of screen, or a newer one. */
  let talking = true
  return {
    /** For each message from the server, before it's passed on. */
    heard: (data: Data) => {
      if (!talking) return
      const next = TALK[given]
      talking = next !== undefined && same(data, next.said)
      if (!talking) return
      given++
      answer(new Uint8Array(next!.answer))
    },
    /** For each message from the browser: whether to pass it on. */
    passes: (data: Data) => {
      if (dropped === given || !same(data, TALK[dropped]!.answer)) return true
      dropped++
      return false
    },
  }
}
