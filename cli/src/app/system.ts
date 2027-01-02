import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { Terminal } from '../tui/terminal.js'

/* This computer, from the app: its browser, editor, clipboard and files. */

const run = promisify(execFile)

/** Signed in over SSH: a browser opened here would be on the wrong screen. */
export const remote = !!(process.env.SSH_CONNECTION || process.env.SSH_TTY)

/** Opens a web page. False when there's no browser to open it in. */
export const openPage = (address: string): Promise<boolean> => {
  const url = URL.canParse(address) ? new URL(address) : null
  if (remote || !url || !/^https?:$/.test(url.protocol)) return Promise.resolve(false)
  const [command, args] =
    process.platform === 'darwin'
      ? ['open', [url.href]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url.href]]
        : ['xdg-open', [url.href]]
  return new Promise((done) => {
    const child = spawn(command as string, args as string[], { stdio: 'ignore', detached: true })
    child.on('error', () => done(false))
    child.on('spawn', () => {
      child.unref()
      done(true)
    })
  })
}

/** Runs something in this terminal, in place of the app, until it ends. Ctrl+C there is for it, not for the app. */
const inTerminal = (terminal: Terminal, command: string, args: string[], env: NodeJS.ProcessEnv = process.env, extra: 'pipe'[] = []) =>
  terminal.lend(
    () =>
      new Promise<{ code: number | null; said: string }>((done, fail) => {
        const ignore = () => {}
        process.on('SIGINT', ignore)
        const child = spawn(command, args, { stdio: ['inherit', 'inherit', 'inherit', ...extra], env, shell: false })
        let said = ''
        child.stdio[3]?.on('data', (chunk: Buffer) => (said += chunk.toString()))
        const end = () => process.off('SIGINT', ignore)
        child.on('error', (error) => {
          end()
          fail(error)
        })
        child.on('close', (code) => {
          end()
          done({ code, said })
        })
      }),
  )

const editors = () =>
  [process.env.VISUAL, process.env.EDITOR, ...(process.platform === 'win32' ? ['notepad'] : ['nano', 'vim', 'vi'])].filter(
    (name): name is string => !!name,
  )

/** Opens text in the person's own editor. Null when they left it as it was. */
export const edit = async (terminal: Terminal, name: string, text: string): Promise<string | null> => {
  const folder = await mkdtemp(join(tmpdir(), 'lunal-edit-'))
  const file = join(folder, basename(name) || 'file')
  try {
    await writeFile(file, text, { mode: 0o600 })
    for (const editor of editors()) {
      // "code --wait": the command, then its own options.
      const [command, ...args] = editor.split(' ').filter(Boolean)
      try {
        const { code } = await inTerminal(terminal, command!, [...args, file])
        if (code) throw new Error(`${command} ended with an error (${code}). Nothing was changed.`)
        const after = await readFile(file, 'utf8')
        return after === text ? null : after
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    throw new Error('No editor found. Set EDITOR to the one you use.')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/** Signs an agent in with a plan, on this computer, and gives back the login. Null when it was stopped. */
export const signInAgent = async (terminal: Terminal, agent: string) => {
  const { code, said } = await inTerminal(
    terminal,
    process.execPath,
    [process.argv[1]!, 'login', agent],
    { ...process.env, LUNAL_LOGIN_FD: '3' },
    ['pipe'],
  )
  if (code === 130 || code === 143) return null
  if (code || !said.trim()) throw new Error('The sign-in didn’t finish. Try again.')
  return said.trim()
}

/** Copies with this computer's own tool where there is one; the terminal is asked too. */
export const copy = (terminal: Terminal, text: string) => {
  terminal.copy(text)
  if (remote) return
  const [command, ...args] =
    process.platform === 'darwin'
      ? ['pbcopy']
      : process.platform === 'win32'
        ? ['clip']
        : process.env.WAYLAND_DISPLAY
          ? ['wl-copy']
          : ['xclip', '-selection', 'clipboard']
  const child = spawn(command!, args, { stdio: ['pipe', 'ignore', 'ignore'] })
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  child.stdin.end(text)
}

export interface Attachment {
  name: string
  mime: string
  base64: string
  size: number
}

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
}
const MAX_FILE = 5 * 1024 * 1024

/** A path as typed, pasted or dropped on the terminal: quotes, "\ " and file:// taken off. */
export const typedPath = (text: string) => {
  const bare = text.trim().replace(/^(['"])(.*)\1$/, '$2')
  if (bare.startsWith('file://')) {
    try {
      return fileURLToPath(bare)
    } catch {
      return bare
    }
  }
  const plain = process.platform === 'win32' ? bare : bare.replace(/\\(.)/g, '$1')
  return resolve(plain.replace(/^~(?=$|\/)/, homedir()))
}
export const looksLikePicture = (text: string) =>
  !text.trim().includes('\n') && /\.(png|jpe?g|gif|webp)['"]?$/i.test(text.trim()) && /^['"]?(\/|~|file:|[A-Za-z]:\\)/.test(text.trim())

export const readAttachment = async (path: string): Promise<Attachment> => {
  const file = typedPath(path)
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) throw new Error(`There’s no file at ${file}.`)
  if (info.size > MAX_FILE) throw new Error(`${basename(file)} is over 5 MB.`)
  const bytes = await readFile(file)
  return { name: basename(file), mime: TYPES[extname(file).toLowerCase()] ?? '', base64: bytes.toString('base64'), size: bytes.length }
}

/** The picture on the clipboard, if that's what's there. */
export const clipboardPicture = async (): Promise<Attachment | null> => {
  let bytes: Buffer | null = null
  if (process.platform === 'darwin') {
    const folder = await mkdtemp(join(tmpdir(), 'lunal-paste-'))
    const file = join(folder, 'picture.png')
    try {
      await run('osascript', [
        '-e',
        `set picture to the clipboard as «class PNGf»`,
        '-e',
        `set out to open for access POSIX file "${file}" with write permission`,
        '-e',
        'write picture to out',
        '-e',
        'close access out',
      ])
      bytes = await readFile(file)
    } catch {
      bytes = null
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  } else if (process.platform === 'linux') {
    const [command, args] = process.env.WAYLAND_DISPLAY
      ? ['wl-paste', ['--type', 'image/png']]
      : ['xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o']]
    bytes = await run(command as string, args as string[], { encoding: 'buffer', maxBuffer: 20 * 1024 * 1024 }).then(
      ({ stdout }) => stdout,
      () => null,
    )
  }
  if (!bytes?.length) return null
  if (bytes.length > MAX_FILE) throw new Error('That picture is over 5 MB.')
  return {
    name: `pasted-${new Date().toISOString().slice(11, 19).replaceAll(':', '-')}.png`,
    mime: 'image/png',
    base64: bytes.toString('base64'),
    size: bytes.length,
  }
}
