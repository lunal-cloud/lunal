import type { Terminal } from '@xterm/headless'

/* For tests of terminals: everything one shows, to compare two, and output to compare them with. */

/** All that can be seen or felt of a terminal: every cell, and how it takes what comes next. */
export const look = (term: Terminal) => {
  const core = (term as unknown as { _core: any })._core
  const rows = (buffer: Terminal['buffer']['normal']) =>
    Array.from({ length: buffer.length }, (_, row) => {
      const line = buffer.getLine(row)!
      const cells = Array.from({ length: term.cols }, (_, column) => {
        const cell = line.getCell(column) as any
        const background = `${cell.getBgColorMode()}:${cell.getBgColor()}`
        // An erased cell has a background and nothing else.
        if (!cell.getChars()) return cell.getWidth() ? background : ''
        const flags = ['Bold', 'Dim', 'Italic', 'Blink', 'Inverse', 'Invisible', 'Strikethrough', 'Overline']
        const on = flags.filter((flag) => cell[`is${flag}`]()).join()
        const extended = cell.hasExtendedAttrs()
        const under = !cell.isUnderline() ? '' : !extended ? '1:-1' : `${cell.extended.underlineStyle || 1}:${cell.getUnderlineColor()}`
        const link = extended && cell.extended.urlId ? core._oscLinkService.getLinkData(cell.extended.urlId)?.uri : ''
        return [cell.getChars(), cell.getFgColorMode(), cell.getFgColor(), background, on, under, link].join(' ')
      })
      // The first line kept may be the end of one that's gone.
      return `${row && line.isWrapped ? '↳' : ''}${cells.join('|').replace(/(\|0:-1)+$/, '')}`
    })
  const { buffer, coreService } = core
  return {
    type: term.buffer.active.type,
    normal: rows(term.buffer.normal),
    full: term.buffer.active.type === 'alternate' ? rows(term.buffer.alternate) : [],
    modes: term.modes,
    cursor: [term.buffer.active.cursorX, term.buffer.active.cursorY, coreService.isCursorHidden],
    shellCursor: [term.buffer.normal.cursorX, term.buffer.normal.cursorY],
    style: [coreService.decPrivateModes.cursorStyle, coreService.decPrivateModes.cursorBlink],
    mouse: core.coreMouseService.activeEncoding,
    region: [buffer.scrollTop, buffer.scrollBottom],
    drawing: [core._charsetService.glevel, core._charsetService.charset?.q],
  }
}

/**
 * Output as an app might print it, made up: the same for the same seed. Every
 * other one has wide characters, and doesn't erase half of one: xterm.js keeps
 * the other half, which nothing can print again. Every third has links, and
 * moves no lines: it forgets where a moved one goes.
 */
export const madeUp = (seed: number, length: number, cols: number, rows: number) => {
  let state = seed
  const upTo = (max: number) => {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) | 0
    return ((state ^ (state >>> 13)) >>> 0) % max
  }
  const one = <T>(...of: T[]) => of[upTo(of.length)]!
  const color = (base: number) =>
    one(`${base + upTo(8)}`, `${base + 60 + upTo(8)}`, `${base + 8};5;${upTo(256)}`, `${base + 8};2;${upTo(256)};9;200`)
  const wide = seed % 2 === 0
  const links = seed % 3 === 0
  const kinds: (() => string)[] = [
    () =>
      one(
        'word ',
        'ls -la ',
        'é',
        'x'.repeat(upTo(cols * 2)),
        '    ',
        wide ? '漢字' : 'kanji',
        wide ? '🔥' : 'fire',
        wide ? '漢'.repeat(upTo(cols)) : '',
      ),
    () => one('\r\n', '\r\n', '\r\n\r\n', '\n', '\r', '\b', '\t', '\r\n'.repeat(upTo(rows))),
    () => `\x1b[${one('0', '1', '2', '22', '3', '7', '27', '9', '53', color(30), color(30), color(40), color(40), '49', '39')}m`,
    () => `\x1b[${one('4', '4:3', '58;5;9;4', '58;2;1;2;3;4:3')}munder\x1b[59;24m`,
    () => `\x1b[${upTo(rows) + 1};${upTo(cols) + 1}H`,
    () => `\x1b[${upTo(6) + 1}${one('A', 'B', 'C', 'D', 'G', 'd', ...(links ? [] : ['L', 'M']), ...(wide ? [] : ['X', 'P', '@']))}`,
    () =>
      one(
        '\r\x1b[2K',
        '\x1b[H\x1b[2J',
        links ? '\r' : `\r\x1b[${upTo(4) + 1}${one('S', 'T')}`,
        '\r\x1b[J',
        '\r\x1b[K',
        wide ? '' : '\x1b[K',
      ),
    () => one(`\x1b7\x1b[1;1H\x1b[4${upTo(8)}mstatus\x1b8`, links ? '\r' : '\r\x1bM', '\x1b(0lqk\x1b(B'),
    () => `\x1b[${one('?1', wide ? '?1' : '?7', '?25', '?6', '4', '?2004', '?1004', '?1000', '?1003', '?1006', '?45')}${one('h', 'l')}`,
    () => one('\x1b[?1049h', '\x1b[?1049l', '\x1b[r', links ? '\x1b[r' : `\x1b[${upTo(5) + 1};${rows - upTo(5)}r`, '\x1b[4 q', '\x1b[1 q'),
    () => (links ? `\x1b]8;;https://a.example/${upTo(9)}\x07link\x1b]8;;\x07` : 'text'),
  ]
  // Mostly text and lines, as it is.
  return Array.from({ length }, () => kinds[one(0, 0, 0, 1, 1, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10)]!()).join('')
}
