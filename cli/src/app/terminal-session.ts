import { FLOW_ACK_BYTES } from '@lunal/shared'
import { getToken } from '../api/client.js'
import { API } from '../config.js'
import type { App } from './app.js'

/*
 * A shell in a task's sandbox, in this terminal: what's typed goes there and
 * what it prints comes here, byte for byte, so editors and colors work as in
 * any terminal. Ctrl+] comes back to Lunal and leaves it running.
 *
 * Core opens it. Where the sandbox can be reached by itself, the bytes then
 * go straight there instead of through core, which halves the way for a
 * sandbox far from it (the protocol is in core's terminal-service and
 * shared's daemon-protocol).
 */

const LEAVE = 0x1d
/** Ctrl+] as newer terminals may send it. */
const LEAVE_CODES = /\x1b\[93;5u/
const RETRY_MS = [300, 1000, 2000, 4000, 8000]
/** Given up after this many tries in a row. */
const MAX_TRIES = 12
/** A straight link that isn't taken over by then is left. */
const SWITCH_TIMEOUT_MS = 10_000

type Message = { type: string; code?: number | string | null; message?: string; url?: string; ticket?: string }
const parse = (data: unknown) => JSON.parse(String(data)) as Message
const note = (text: string) => process.stdout.write(`\r\n\x1b[2m${text}\x1b[0m\r\n`)

/** Shows the shell until they leave it or it ends. Gives back how it went. */
export const openTerminal = (app: App, taskId: string, shellId: string) =>
  new Promise<{ ended: boolean; error?: string }>((resolve) => {
    const { terminal } = app
    const url = `${API.replace(/^http/, 'ws')}/api/tasks/${taskId}/terminal`
    let socket: WebSocket | null = null
    let direct: WebSocket | null = null
    /** Whose output is drawn, and who gets the keys. While it moves over, keys wait. */
    let mode: 'core' | 'switching' | 'direct' = 'core'
    let switchTimer: ReturnType<typeof setTimeout> | undefined
    /** What the straight link has sent before core's last byte. */
    let early: (Uint8Array | 'reset')[] = []
    let waiting: string[] = []
    let tries = 0
    let over = false
    let retry: ReturnType<typeof setTimeout> | null = null
    const decoder = new TextDecoder()

    const send = (to: WebSocket | null, message: object) => {
      if (to?.readyState === WebSocket.OPEN) to.send(JSON.stringify(message))
    }
    /** Draws, and says so once it's out: a shell that prints faster than this draws is held back. */
    const drawer = (ack: (bytes: number) => void) => {
      let drawn = 0
      return (bytes: Uint8Array) =>
        process.stdout.write(bytes, () => {
          drawn += bytes.length
          if (drawn < FLOW_ACK_BYTES) return
          ack(drawn)
          drawn = 0
        })
    }
    const fromCore = drawer((bytes) => send(socket, { type: 'ack', bytes }))
    const fromDirect = drawer((bytes) => send(direct, { type: 'ack', bytes }))
    const clear = () => process.stdout.write('\x1b[0m\x1b[2J\x1b[3J\x1b[H')

    const type = (data: string) => {
      if (mode === 'switching') waiting.push(data)
      else send(mode === 'direct' ? direct : socket, { type: 'input', data })
    }
    const release = () => {
      const held = waiting
      waiting = []
      held.forEach(type)
    }
    const dropDirect = () => {
      clearTimeout(switchTimer)
      const link = direct
      direct = null
      early = []
      link?.close()
      if (mode === 'core') return
      mode = 'core'
      send(socket, { type: 'direct-off' })
      release()
    }
    const takeDirect = ({ url: to, ticket }: Message) => {
      if (!to || direct) return
      let link: WebSocket
      try {
        link = new WebSocket(to)
      } catch {
        return
      }
      link.binaryType = 'arraybuffer'
      direct = link
      mode = 'switching'
      switchTimer = setTimeout(dropDirect, SWITCH_TIMEOUT_MS)
      link.onopen = () => send(link, { type: 'auth', ticket, flow: true })
      link.onmessage = ({ data }) => {
        if (direct !== link) return
        if (typeof data !== 'string') {
          const bytes = new Uint8Array(data as ArrayBuffer)
          if (mode === 'direct') fromDirect(bytes)
          else early.push(bytes)
          return
        }
        // A flood skipped ahead: the screen starts over.
        if (parse(data).type !== 'reset') return
        if (mode === 'direct') clear()
        else early.push('reset')
      }
      link.onclose = link.onerror = () => direct === link && dropDirect()
    }
    /** Core has sent its last byte: from here on, the straight link's. */
    const settle = () => {
      if (mode !== 'switching' || !direct) return
      clearTimeout(switchTimer)
      mode = 'direct'
      for (const item of early) {
        if (item === 'reset') clear()
        else fromDirect(item)
      }
      early = []
      release()
    }

    const size = () => ({ cols: Math.min(500, Math.max(10, terminal.columns)), rows: Math.min(200, Math.max(5, terminal.rows)) })
    const resized = () => send(socket, { type: 'resize', ...size() })
    const finish = (result: { ended: boolean; error?: string }) => {
      if (over) return
      over = true
      if (retry) clearTimeout(retry)
      clearTimeout(switchTimer)
      process.stdout.off('resize', resized)
      direct?.close()
      socket?.close()
      restore()
      resolve(result)
    }

    const connect = () => {
      const link = new WebSocket(url)
      link.binaryType = 'arraybuffer'
      socket = link
      link.onopen = () =>
        send(link, { type: 'auth', token: getToken(), terminal: shellId, wake: true, flow: true, direct: true, ...size() })
      link.onmessage = ({ data }) => {
        if (over || socket !== link) return
        if (typeof data !== 'string') {
          tries = 0
          if (mode !== 'direct') fromCore(new Uint8Array(data as ArrayBuffer))
          return
        }
        const message = parse(data)
        if (message.type === 'ready') tries = 0
        else if (message.type === 'reset') mode !== 'direct' && clear()
        else if (message.type === 'reconnecting') note('Reconnecting to the sandbox…')
        else if (message.type === 'direct') takeDirect(message)
        else if (message.type === 'switched') settle()
        else if (message.type === 'exit') finish({ ended: true })
        else if (message.type === 'error')
          finish({ ended: false, error: message.code === 'taken' ? 'This terminal was opened in another window.' : message.message })
      }
      link.onclose = () => {
        if (over || socket !== link) return
        dropDirect()
        if (++tries > MAX_TRIES) return finish({ ended: false, error: 'The connection to the sandbox was lost.' })
        if (tries === 1) note('Connection lost. Trying again… (ctrl+] goes back to Lunal)')
        retry = setTimeout(connect, RETRY_MS[Math.min(tries - 1, RETRY_MS.length - 1)])
      }
      // Its close comes next, and deals with it.
      link.onerror = () => {}
    }

    const restore = terminal.passThrough((bytes) => {
      const text = decoder.decode(bytes, { stream: true })
      if (bytes.includes(LEAVE) || LEAVE_CODES.test(text)) return finish({ ended: false })
      // Core takes 64 KB at a time: a long paste goes in parts.
      for (let at = 0; at < text.length; at += 16_000) type(text.slice(at, at + 16_000))
    })
    clear()
    process.stdout.write('\x1b[2mOpening a terminal in the sandbox. Ctrl+] comes back to Lunal and leaves it running.\x1b[0m\r\n')
    process.stdout.on('resize', resized)
    connect()
  })
