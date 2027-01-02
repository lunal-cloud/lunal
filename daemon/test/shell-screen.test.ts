import { unfinishedAt } from '@lunal/shared'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal } from '@xterm/headless'
import { describe, expect, test } from 'vitest'
import { ShellScreen } from '../src/shell-screen.ts'
import { look, madeUp } from './terminal-look.ts'

const bytes = (text: string) => new Uint8Array(Buffer.from(text))

/** A browser's terminal. */
const browser = (cols = 80, rows = 24) => {
  const term = new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true })
  term.loadAddon(new Unicode11Addon())
  term.unicode.activeVersion = '11'
  return {
    term,
    write: (data: Uint8Array) => new Promise<void>((resolve) => term.write(data, resolve)),
    look: () => look(term),
  }
}

describe('what’s still arriving', () => {
  test.each([
    ['plain', 5],
    ['a\x1b[31mred', 9],
    ['a\x1b[31', 1],
    ['a\x1b', 1],
    ['a\x1b]0;title', 1],
    ['a\x1b]0;title\x07', 11],
    ['a\x1b]0;title\x1b', 1],
    ['a\x1b]0;title\x1b\\', 12],
    ['a\x1b(', 1],
    ['a\x1b(0', 4],
    ['a\x1b[0m\x1b', 5],
  ])('%j ends at %i', (text, end) => expect(unfinishedAt(bytes(text))).toBe(end))

  test('a character cut in half', () => {
    const fire = bytes('ok🔥')
    expect(unfinishedAt(fire)).toBe(6)
    for (const cut of [5, 4, 3]) expect(unfinishedAt(fire.subarray(0, cut))).toBe(2)
  })
})

/** Everything an app can leave on: full screen, no cursor, the mouse, a scroll region, line drawing. */
const APP = [
  'shell line\r\n\x1b[1;32m$\x1b[0m htop\r\n',
  '\x1b]0;htop\x07\x1b[?1049h\x1b[?1h\x1b[?2004h\x1b[?1000h\x1b[?1002h\x1b[?1006h\x1b[?25l\x1b[2J\x1b[1;1Hdrawn once, at the start',
  '\x1b[3;20r\x1b[5 q\x1b[10;8H\x1b[44mblue\x1b[0m \x1b[38;2;10;20;30mtrue color',
  '\x1b(0lqqk',
].join('')

describe('a saved screen', () => {
  test.each([
    ['a prompt', 'one\r\ntwo\r\n\x1b[1;31m$ \x1b[0mls'],
    ['a full-screen app', APP],
    ['lines off the top', Array.from({ length: 400 }, (_, i) => `\x1b[3${i % 8}mline ${i}\x1b[0m`).join('\r\n')],
    ['a line longer than the screen', `${'long '.repeat(60)}\r\n$ `],
    ['wide characters', 'emoji 🔥 漢字 é\r\n$ '],
    ['a terminal left by its app', `${APP}\x1b(B\x1b[r\x1b[?1049l\x1b[?25h\x1b[?1000l\x1b[?1006l$ `],
  ])('%s looks and works the same', async (_, output) => {
    const shell = new ShellScreen(80, 24)
    shell.print(bytes(output))
    const [live, back] = [browser(), browser()]
    await live.write(bytes(output))
    await back.write(shell.save())
    expect(back.look()).toEqual(live.look())
    // And goes on the same.
    const more = bytes('xqx\x1b[A\x1b[2Cmore\r\n\r\n\r\nend')
    await live.write(more)
    await back.write(more)
    expect(back.look()).toEqual(live.look())
  })

  test('wherever the output is cut', async () => {
    const all = bytes(`${APP}\x1b(B 漢字 🔥 \x1b]0;a title\x1b\\ and \x1b7\x1b[1;1H\x1b[45mstatus\x1b8 \x1b[7;3Hthe end`)
    const live = browser()
    await live.write(all)
    for (let cut = 1; cut < all.length; cut++) {
      const shell = new ShellScreen(80, 24)
      shell.print(all.subarray(0, cut))
      const back = browser()
      await back.write(shell.save())
      await back.write(all.subarray(cut))
      expect(back.look(), `cut at ${cut}`).toEqual(live.look())
      shell.dispose()
    }
  })

  test('is never longer than it may be, dropping the oldest lines', () => {
    const shell = new ShellScreen(200, 24)
    for (let i = 0; i < 6000; i++) shell.print(bytes(`${i} ${'x'.repeat(190)}\r\n`))
    const saved = Buffer.from(shell.save()).toString()
    expect(saved.length).toBeLessThanOrEqual(512 * 1024 + 100)
    expect(saved).toContain('5999 xxx')
  })
})

test('a saved screen is the same after anything printed, and so is what comes next', async () => {
  for (let seed = 1; seed <= 300; seed++) {
    const [cols, rows] = [20 + (seed % 30), 6 + (seed % 9)]
    const shell = new ShellScreen(cols, rows)
    const live = browser(cols, rows)
    // Some are cut while drawing lines, either way apps turn that on.
    const [on, off] = [
      ['', ''],
      ['\x1b(0', 'lqk\x1b(B'],
      ['\x1b)0\x0e', 'lqk\x0f'],
    ][seed % 3]!
    const before = bytes(madeUp(seed, 30 + (seed % 120), cols, rows) + on)
    const after = bytes(off + madeUp(seed + 1000, 25, cols, rows))
    shell.print(before)
    await live.write(before)
    const back = browser(cols, rows)
    await back.write(shell.save())
    expect(back.look(), `seed ${seed}`).toEqual(live.look())
    await live.write(after)
    await back.write(after)
    expect(back.look(), `seed ${seed}, later`).toEqual(live.look())
    for (const { term } of [live, back]) term.dispose()
    shell.dispose()
  }
})

describe('what was missed', () => {
  test('from any place still kept', () => {
    const shell = new ShellScreen(80, 24)
    shell.print(bytes('one '))
    const place = { stream: shell.stream, at: shell.at }
    shell.print(bytes('two '))
    shell.print(bytes('three'))
    expect(Buffer.from(shell.since(place, 80, 24)!).toString()).toBe('two three')
    expect(Buffer.from(shell.since({ ...place, at: 6 }, 80, 24)!).toString()).toBe('o three')
    expect(shell.since({ ...place, at: shell.at }, 80, 24)).toHaveLength(0)
  })

  test('not from another shell, a place ahead, another size, or too long ago', () => {
    const shell = new ShellScreen(80, 24)
    shell.print(bytes('one'))
    const place = { stream: shell.stream, at: 1 }
    expect(shell.since({ ...place, stream: 'other' }, 80, 24)).toBeNull()
    expect(shell.since({ ...place, at: 4 }, 80, 24)).toBeNull()
    expect(shell.since(place, 90, 24)).toBeNull()
    shell.resize(90, 24)
    expect(shell.since(place, 90, 24)).toBeNull()
    expect(shell.since({ ...place, at: 3 }, 90, 24)).toHaveLength(0)
    for (let i = 0; i < 20; i++) shell.print(new Uint8Array(64 * 1024).fill(97))
    expect(shell.since({ ...place, at: 3 }, 90, 24)).toBeNull()
  })
})

test('text reads as it looks', () => {
  const shell = new ShellScreen(20, 5)
  shell.print(bytes(`progress 10%\rprogress 99%\r\n${'w'.repeat(30)}\r\n$ `))
  expect(shell.text(10)).toBe(`progress 99%\n${'w'.repeat(30)}\n$ `)
  expect(shell.text(1)).toBe('$ ')
})

test('what’s shown above a new shell has no full-screen app in it', () => {
  const shell = new ShellScreen(80, 24)
  shell.print(bytes(APP))
  const history = Buffer.from(shell.history(64 * 1024)).toString()
  expect(history).toContain('shell line')
  expect(history).not.toContain('drawn once')
  expect(history).not.toContain('\x1b[?')
})
