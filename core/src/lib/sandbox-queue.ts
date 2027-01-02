/*
 * What sandboxes have sent that waits in core for a slower browser. Each
 * response and socket holds its sandbox back once enough of it waits. A
 * daemon that doesn't (an older one, or something else with its token) stops
 * being waited on at a limit all of its sandbox's streams share, so no
 * sandbox can fill core's memory.
 */

/** Waiting for one browser before its sandbox is asked to hold back. Enough to keep a fast one busy for a round trip. */
export const MAX_QUEUED_BYTES = 4 * 1024 * 1024
/** Waiting in core for everything a sandbox serves. */
export const MAX_SANDBOX_BYTES = 64 * 1024 * 1024
/** A stream with less than this waiting isn't what's filling it up. */
const SMALL_BYTES = 512 * 1024

const queues = new Map<string, Set<() => number>>()

/**
 * Counts one stream towards its sandbox's limit, until `close`: `size` is how
 * much of it waits here, and `hold` asks the sandbox to stop sending, or to go on.
 */
export const openQueue = (sandboxId: string, size: () => number, hold: (on: boolean) => void) => {
  const queue = queues.get(sandboxId) ?? new Set()
  queues.set(sandboxId, queue.add(size))
  let holding = false
  return {
    /** Whether the stream can go on, asked after each piece taken in. */
    fits: () => {
      if (size() <= SMALL_BYTES) return true
      let total = 0
      for (const each of queue) total += each()
      return total <= MAX_SANDBOX_BYTES
    },
    /** After a piece was written out to the browser. */
    wrote: () => {
      if (holding || size() <= MAX_QUEUED_BYTES) return
      holding = true
      hold(true)
    },
    /** When the browser has taken a piece. */
    taken: () => {
      if (!holding || size() > MAX_QUEUED_BYTES / 2) return
      holding = false
      hold(false)
    },
    close: () => {
      queue.delete(size)
      if (!queue.size && queues.get(sandboxId) === queue) queues.delete(sandboxId)
    },
  }
}
