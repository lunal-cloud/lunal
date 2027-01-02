/*
 * Flow control for a terminal's output, between whoever holds the shell's
 * output and one browser drawing it. A shell can print faster than a browser
 * draws (cat a big file, a chatty dev server): without this the browser's
 * queue grows and every keystroke's echo waits behind it.
 *
 * The browser tells how much it has drawn (an `ack` every FLOW_ACK_BYTES).
 * Past HIGH_WATER_BYTES not yet drawn, output is held back; once the browser
 * is down to LOW_WATER_BYTES it gets what was held. A flood that holds back
 * more than MAX_HELD_BYTES skips ahead instead, like mosh: the browser's
 * screen is reset and redrawn from the shell's recent output, so it shows
 * where the shell is now rather than replaying everything in between.
 * (Bun's PTY can't pause its reads, so the shell itself isn't slowed.)
 */

/** How often the browser acks what it has drawn, in bytes. Under LOW_WATER_BYTES, or it could stall. */
export const FLOW_ACK_BYTES = 16 * 1024
const HIGH_WATER_BYTES = 256 * 1024
const LOW_WATER_BYTES = 64 * 1024
const MAX_HELD_BYTES = 1024 * 1024

export class TerminalPacer {
  private unacked = 0
  private behind = false
  private held: Uint8Array[] = []
  private heldBytes = 0
  private skipped = false
  /** A new screen was asked for, and isn't here yet. */
  private resyncing = false

  constructor(
    private readonly out: {
      /** Sends output on to the browser. */
      send(chunk: Uint8Array): void
      /**
       * Skips ahead: the browser's screen drawn afresh as it is now. At once or a
       * moment later; either way it calls `reset`, then `replayed` with what it sent,
       * and output until then is dropped: the new screen has it.
       */
      resync(): void
    },
  ) {}

  /** Output as the shell prints it: sent, or held while the browser is behind. */
  push(chunk: Uint8Array) {
    if (this.resyncing) return
    if (this.behind) {
      if (this.skipped) return
      this.held.push(chunk)
      this.heldBytes += chunk.length
      // Too much to replay: skip ahead once the browser has caught up.
      if (this.heldBytes > MAX_HELD_BYTES) {
        this.skipped = true
        this.held = []
        this.heldBytes = 0
      }
      return
    }
    this.out.send(chunk)
    this.count(chunk.length)
  }

  /** The browser's screen was reset and this much replayed: counted, never held. */
  replayed(bytes: number) {
    this.count(bytes)
  }

  /** The browser's screen was reset: nothing held, nothing owed. */
  reset() {
    this.unacked = 0
    this.behind = false
    this.held = []
    this.heldBytes = 0
    this.skipped = false
    this.resyncing = false
  }

  /** The browser has drawn this much more. */
  ack(bytes: number) {
    this.unacked = Math.max(0, this.unacked - bytes)
    if (this.resyncing || !this.behind || this.unacked > LOW_WATER_BYTES) return
    if (this.skipped) return this.skipAhead()
    this.behind = false
    const held = this.held
    this.held = []
    this.heldBytes = 0
    // Sent in order; if the browser falls behind again on the way, the rest is held again.
    for (const chunk of held) this.push(chunk)
  }

  /** Sends everything held back now, however far behind the browser is (output switching to another path). */
  drain() {
    if (this.resyncing) return
    if (this.skipped) return this.skipAhead()
    const { held } = this
    this.reset()
    for (const chunk of held) this.out.send(chunk)
  }

  private skipAhead() {
    this.resyncing = true
    this.out.resync()
  }

  private count(bytes: number) {
    this.unacked += bytes
    if (this.unacked > HIGH_WATER_BYTES) this.behind = true
  }
}
