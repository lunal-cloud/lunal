import { isDesktopInput } from '@lunal/shared'
import { expect, test } from 'vitest'
import { encoding, WINDOWS_SOURCE } from '../src/screen/encoding.ts'
import { flvReader } from '../src/screen/flv.ts'
import { pressFor } from '../src/screen/keys.ts'
import { commandLine, guidBytes, packRows } from '../src/screen/windows-capture.ts'
import { CLIPBOARD, DRAWN, frameMessage, KEY, message, MOUSE, parseInput } from '../src/screen/protocol.ts'

const tag = (type: number, body: number[]) => {
  const head = Buffer.alloc(11)
  head[0] = type
  head.writeUIntBE(body.length, 1, 3)
  const end = Buffer.alloc(4)
  end.writeUInt32BE(11 + body.length)
  return Buffer.concat([head, Buffer.from(body), end])
}

test('reads frames out of the encoder’s output, however it’s cut up', () => {
  const output = Buffer.concat([
    Buffer.alloc(13),
    tag(18, [1, 2, 3]),
    tag(9, [0x17, 0, 0, 0, 0, 1, 66]),
    tag(9, [0x17, 1, 0, 0, 0, 7, 8, 9]),
    tag(9, [0x27, 1, 0, 0, 0, 5]),
    tag(9, [0x17, 2, 0, 0, 0]),
  ])
  const expected = [
    { type: 'config', key: true, data: [1, 66] },
    { type: 'frame', key: true, data: [7, 8, 9] },
    { type: 'frame', key: false, data: [5] },
  ]
  const plain = (pieces: ReturnType<ReturnType<typeof flvReader>>) => pieces.map((piece) => ({ ...piece, data: [...piece.data] }))
  expect(plain(flvReader()(output))).toEqual(expected)
  const read = flvReader()
  expect([...output].flatMap((byte) => plain(read(Buffer.from([byte]))))).toEqual(expected)
})

test('a frame goes on once it’s whole, without waiting for the next', () => {
  const read = flvReader()
  read(Buffer.alloc(13))
  expect(read(tag(9, [0x27, 1, 0, 0, 0, 5]))).toHaveLength(1)
})

test('the encoder’s options go with the right side, and none has it hold a picture', () => {
  for (const options of [encoding(WINDOWS_SOURCE), encoding({ width: 1280, height: 800 })]) {
    const input = options.indexOf('-i')
    // ffmpeg refuses to start over an input's option among the output's, or the other way round.
    for (const option of ['-probesize', '-framerate', '-f']) expect(options.indexOf(option)).toBeLessThan(input)
    expect(options.join(' ')).not.toMatch(/nobuffer|thread_queue_size/)
  }
  expect(encoding({ width: 1280, height: 800 })).toContain('1280x800')
})

test('reads Windows’ pictures as they lie in memory', () => {
  expect(guidBytes('770aae78-f26f-4dba-a829-253c83d1b387').toString('hex')).toBe('78ae0a776ff2ba4da829253c83d1b387')
  const target = new Uint8Array(8)
  packRows(Uint8Array.from([1, 2, 3, 4, 0, 0, 5, 6, 7, 8, 0, 0]), target, 6, 4, 2)
  expect([...target]).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  expect(commandLine(['C:\\Users\\A b\\ffmpeg.exe', '-i', 'pipe:0', 'say "hi"', 'end \\'])).toBe(
    '"C:\\Users\\A b\\ffmpeg.exe" -i pipe:0 "say \\"hi\\"" "end \\\\"',
  )
})

test('reads what the page sends, and nothing else', () => {
  const key = Buffer.concat([Buffer.from([KEY, 1, 0, 4]), Buffer.from('KeyEé')])
  expect(parseInput(key)).toEqual({ type: 'key', down: true, text: false, code: 'KeyE', key: 'é' })
  expect(parseInput(Buffer.from([KEY, 1, 0, 90, 65]))).toBeNull()
  expect(parseInput(Buffer.from([MOUSE, 1, 0xff, 0xff, 0, 0, 0, 0, 0xff, 0x88]))).toEqual({
    type: 'mouse',
    buttons: 1,
    x: 65535,
    y: 0,
    wheelX: 0,
    wheelY: -120,
  })
  expect(parseInput(Buffer.from([MOUSE, 1]))).toBeNull()
  expect(parseInput(message(CLIPBOARD, Buffer.from('hé')))).toEqual({ type: 'clipboard', text: 'hé' })
  expect(parseInput(Buffer.from([]))).toBeNull()
  expect(frameMessage(258, true, Buffer.from([9]))).toEqual(Buffer.from([1, 1, 0, 0, 1, 2, 9]))
})

test('only what a person does counts as using the desktop', () => {
  expect([KEY, MOUSE, CLIPBOARD].every((kind) => isDesktopInput(Buffer.from([kind])))).toBe(true)
  expect(isDesktopInput(Buffer.from([DRAWN, 0, 0, 0, 1]))).toBe(false)
})

/** A US keyboard: letters and digits are their own key, capitals and "!" take Shift. */
const us = (character: string) => {
  if (/[a-z]/.test(character)) return character.toUpperCase().charCodeAt(0)
  if (/[A-Z]/.test(character)) return 0x100 | character.charCodeAt(0)
  if (/[0-9]/.test(character)) return character.charCodeAt(0)
  return character === '!' ? 0x131 : -1
}
const press = (key: string, held: number[] = [], { code = '', text = false } = {}) => pressFor({ code, key, text }, new Set(held), us)

test('types with real keys where the machine’s keyboard has them', () => {
  expect(press('a')).toEqual({ vk: 65 })
  expect(press('A', [0xa0])).toEqual({ vk: 65 })
  expect(press('ArrowUp', [], { code: 'ArrowUp' })).toEqual({ vk: 0x26, extended: true })
  expect(press('F5', [], { code: 'F5' })).toEqual({ vk: 0x74 })
  expect(press('Dead', [], { code: 'KeyE' })).toBeNull()
})

test('and the character itself where they’d type another', () => {
  // Caps Lock, a character it lacks, and one made with Option or AltGr.
  expect(press('A')).toEqual({ character: 'A' })
  expect(press('é')).toEqual({ character: 'é' })
  expect(press('😀')).toEqual({ character: '😀' })
  expect(press('a', [0xa4], { text: true })).toEqual({ character: 'a' })
})

test('a shortcut is the key, whatever it would type', () => {
  expect(press('C', [0xa2])).toEqual({ vk: 67 })
  expect(press('!', [0x5b])).toEqual({ vk: 0x31 })
})
