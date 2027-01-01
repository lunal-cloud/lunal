/*
 * Which way to show a sandbox's desktop by: straight from the sandbox, or
 * through Lunal. Straight is mostly quicker, but some providers send everyone
 * through one place, which can be far from both the sandbox and here. So both
 * are timed, each time a sandbox's desktop opens, and what's found holds for
 * the next desktop at the same provider, until that one's been timed too.
 */

/** The two ways' echoes: WebSockets that say back what they're sent. */
export interface Echoes {
  direct: string
  lunal: string
}
export type Way = keyof Echoes

const KEY = 'lunal:desktop-way:'
/** There and back this many times: the one in the middle counts. */
const TRIPS = 5
const TIMEOUT_MS = 10_000
/** How much quicker the way through Lunal must be to take it: about the same, straight leaves Lunal out of it. */
const CLEARLY = 0.85

const roundTrip = (url: string) =>
  new Promise<number | null>((resolve) => {
    const socket = new WebSocket(url)
    const took: number[] = []
    let sentAt = 0
    const done = (time: number | null) => {
      clearTimeout(timer)
      socket.onclose = null
      socket.close()
      resolve(time)
    }
    const timer = setTimeout(done, TIMEOUT_MS, null)
    const ask = () => {
      sentAt = performance.now()
      socket.send('?')
    }
    socket.onopen = ask
    socket.onmessage = () => {
      took.push(performance.now() - sentAt)
      if (took.length < TRIPS) return ask()
      done(took.sort((a, b) => a - b)[Math.floor(TRIPS / 2)]!)
    }
    socket.onclose = () => done(null)
  })

/** Where a provider's own way goes: its host, without the part that's the sandbox's. */
const providerOf = ({ direct }: Echoes) => new URL(direct).host.split('.').slice(1).join('.')

const timed = new Map<string, Way>()

/** The quicker way, as far as is known. */
export const quickerWay = (echoes: Echoes): Way => {
  const known = timed.get(new URL(echoes.direct).host)
  if (known) return known
  try {
    return localStorage.getItem(KEY + providerOf(echoes)) === 'lunal' ? 'lunal' : 'direct'
  } catch {
    return 'direct'
  }
}

/** Times both, once for each sandbox: the quicker way, or null when they couldn't be compared. */
export const timeWays = async (echoes: Echoes): Promise<Way | null> => {
  const { host } = new URL(echoes.direct)
  const known = timed.get(host)
  if (known) return known
  const [direct, lunal] = await Promise.all([roundTrip(echoes.direct), roundTrip(echoes.lunal)])
  if (direct === null || lunal === null) return null
  const way = lunal < direct * CLEARLY ? 'lunal' : 'direct'
  timed.set(host, way)
  try {
    localStorage.setItem(KEY + providerOf(echoes), way)
  } catch {
    // Not kept then: found out again next time.
  }
  return way
}
