import { encoding, type Picture } from './encoding.ts'

/*
 * The Windows screen, read as Windows itself hands it out when it changes
 * (Desktop Duplication): nothing to do while it's still, and a change is here
 * the moment it's drawn. ffmpeg can do the same only with a graphics card,
 * which sandboxes don't have. The way it has without one copies the screen by
 * GDI, 40 to 70 ms each time: 20 pictures a second at best, each late.
 *
 * A process of its own per viewer (`lunal-capture-1 <ffmpeg>`), as all it does
 * is wait: for a change, then for ffmpeg to take the picture. Nothing else
 * gets a turn, so ffmpeg is started, and written to, by Windows' own calls.
 * It writes the video to where this one's output goes. When this ends, its
 * input does, and so does ffmpeg. This ends by itself when the screen changes
 * size or is locked, and at once where it can't be read this way.
 */
export const CAPTURE_ARG = 'lunal-capture-1'

const FACTORY = '770aae78-f26f-4dba-a829-253c83d1b387'
const OUTPUT1 = '00cddea8-939b-4b83-a340-a685226666cc'
const D3D11_SDK_VERSION = 7
/** Pictures as GDI's and ours are: blue, green, red, nothing. */
const BGRA_SUPPORT = 0x20
const FORMAT_BGRA = 87
const WAIT_TIMEOUT = 0x887a0027
/** How long to wait for a change before looking whether ffmpeg is still there. */
const WAIT_MS = 100
/** Room between here and ffmpeg: less than a picture, so what waits there is never old. */
const PIPE_BYTES = 1024 * 1024
const HANDLE_FLAG_INHERIT = 1
const STARTF_USESTDHANDLES = 0x100
const CREATE_NO_WINDOW = 0x08000000

/** A COM interface's id, as it is in memory. */
export const guidBytes = (guid: string) => {
  const hex = guid.replaceAll('-', '')
  const bytes = Buffer.from(hex, 'hex')
  return Buffer.concat([bytes.subarray(0, 4).reverse(), bytes.subarray(4, 6).reverse(), bytes.subarray(6, 8).reverse(), bytes.subarray(8)])
}

/** The rows of a picture without what the machine leaves after each. */
export const packRows = (source: Uint8Array, target: Uint8Array, pitch: number, row: number, height: number) => {
  if (pitch === row) return target.set(source.subarray(0, row * height))
  for (let y = 0; y < height; y++) target.set(source.subarray(y * pitch, y * pitch + row), y * row)
}

interface Screen extends Picture {
  /** Puts the next picture in `target`: false when nothing changed for WAIT_MS. Throws when the screen can't be read any more. */
  next(target: Uint8Array): boolean
}

const openScreen = async (): Promise<Screen> => {
  const { CFunction, dlopen, ptr, read, toArrayBuffer } = await import('bun:ffi')
  type Pointer = Parameters<typeof read.ptr>[0]
  const { symbols: dxgi } = dlopen('dxgi.dll', { CreateDXGIFactory1: { args: ['ptr', 'ptr'], returns: 'i32' } })
  const { symbols: d3d } = dlopen('d3d11.dll', {
    D3D11CreateDevice: { args: ['ptr', 'i32', 'ptr', 'u32', 'ptr', 'u32', 'u32', 'ptr', 'ptr', 'ptr'], returns: 'i32' },
  })
  /** An object's method, by its place in its interface. */
  const method = (object: Pointer, index: number, args: string[], returns = 'i32') => {
    const code = read.ptr(read.ptr(object, 0) as Pointer, index * 8) as Pointer
    const call = CFunction({ ptr: code, args: ['ptr', ...args], returns } as never) as unknown as (...args: unknown[]) => number
    return (...given: unknown[]) => call(object, ...given) >>> 0
  }
  const check = (what: string, result: number) => {
    if (result) throw new Error(`${what}: ${result.toString(16)}`)
  }
  /** Where a call puts the object it gives back. */
  const slot = () => {
    const memory = new BigUint64Array(1)
    return { memory, take: () => Number(memory[0]) as Pointer }
  }

  const factory = slot()
  check('CreateDXGIFactory1', dxgi.CreateDXGIFactory1(ptr(guidBytes(FACTORY)), ptr(factory.memory)) >>> 0)
  const adapter = slot()
  check('EnumAdapters1', method(factory.take(), 12, ['u32', 'ptr'])(0, ptr(adapter.memory)))
  const output = slot()
  check('EnumOutputs', method(adapter.take(), 7, ['u32', 'ptr'])(0, ptr(output.memory)))
  const output1 = slot()
  check('IDXGIOutput1', method(output.take(), 0, ['ptr', 'ptr'])(ptr(guidBytes(OUTPUT1)), ptr(output1.memory)))
  const device = slot()
  const context = slot()
  const level = new Uint32Array(1)
  check(
    'D3D11CreateDevice',
    d3d.D3D11CreateDevice(
      adapter.take(),
      0,
      null,
      BGRA_SUPPORT,
      null,
      0,
      D3D11_SDK_VERSION,
      ptr(device.memory),
      ptr(level),
      ptr(context.memory),
    ) >>> 0,
  )
  const duplication = slot()
  check('DuplicateOutput', method(output1.take(), 22, ['ptr', 'ptr'])(device.take(), ptr(duplication.memory)))
  const screen = duplication.take()

  const about = Buffer.alloc(64)
  method(screen, 7, ['ptr'], 'void')(ptr(about))
  const width = about.readUInt32LE(0)
  const height = about.readUInt32LE(4)
  if (about.readUInt32LE(16) !== FORMAT_BGRA) throw new Error(`Its pictures are of another kind (${about.readUInt32LE(16)})`)
  // With a graphics card they're on it, for ffmpeg's own way to fetch.
  if (!about.readUInt32LE(32)) throw new Error('Its pictures aren’t in memory')

  const acquire = method(screen, 8, ['u32', 'ptr', 'ptr'])
  const map = method(screen, 12, ['ptr'])
  const unmap = method(screen, 13, [])
  const release = method(screen, 14, [])
  const info = Buffer.alloc(64)
  const resource = slot()
  const mapped = Buffer.alloc(16)
  let first = true
  return {
    width,
    height,
    next(target) {
      const result = acquire(WAIT_MS, ptr(info), ptr(resource.memory))
      if (result === WAIT_TIMEOUT) return false
      check('AcquireNextFrame', result)
      try {
        // Only the cursor moved, which the browser shows itself. The first is the whole screen as it is.
        if (!first && info.readBigInt64LE(0) === 0n) return false
        check('MapDesktopSurface', map(ptr(mapped)))
        const pitch = mapped.readInt32LE(0)
        const at = Number(mapped.readBigUInt64LE(8)) as Pointer
        packRows(new Uint8Array(toArrayBuffer(at, 0, pitch * height)), target, pitch, width * 4, height)
        unmap()
        first = false
        return true
      } finally {
        method(resource.take(), 2, [], 'u32')()
        release()
      }
    },
  }
}

/** A command line as Windows splits it again. */
export const commandLine = (args: string[]) =>
  args.map((arg) => (/^[^\s"]+$/.test(arg) ? arg : `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`)).join(' ')

/** Starts a program that writes where this one does, and gives what it reads: false once it's gone. */
const startReader = async (command: string[]) => {
  const { dlopen, ptr } = await import('bun:ffi')
  const { symbols: kernel } = dlopen('kernel32.dll', {
    CreatePipe: { args: ['ptr', 'ptr', 'ptr', 'u32'], returns: 'i32' },
    SetHandleInformation: { args: ['u64', 'u32', 'u32'], returns: 'i32' },
    GetStdHandle: { args: ['i32'], returns: 'u64' },
    CreateProcessW: { args: ['ptr', 'ptr', 'ptr', 'ptr', 'i32', 'u32', 'ptr', 'ptr', 'ptr', 'ptr'], returns: 'i32' },
    CloseHandle: { args: ['u64'], returns: 'i32' },
    WaitForSingleObject: { args: ['u64', 'u32'], returns: 'u32' },
    WriteFile: { args: ['u64', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'i32' },
  })
  const ends = new BigUint64Array(2)
  if (!kernel.CreatePipe(ptr(ends), ptr(ends, 8), null, PIPE_BYTES)) throw new Error('No pipe')
  const [input, ours] = [ends[0]!, ends[1]!]
  const [output, errors] = [kernel.GetStdHandle(-11), kernel.GetStdHandle(-12)]
  // Only these are passed on: with our end of the pipe too, it would never see its input end.
  for (const handle of [input, output, errors]) kernel.SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)

  // STARTUPINFOW, and PROCESS_INFORMATION after it.
  const startup = Buffer.alloc(104)
  startup.writeUInt32LE(startup.length, 0)
  startup.writeUInt32LE(STARTF_USESTDHANDLES, 60)
  for (const [i, handle] of [input, output, errors].entries()) startup.writeBigUInt64LE(BigInt(handle), 80 + i * 8)
  const started = new BigUint64Array(3)
  const line = Buffer.from(`${commandLine(command)}\0`, 'utf16le')
  if (!kernel.CreateProcessW(null, ptr(line), null, null, 1, CREATE_NO_WINDOW, null, null, ptr(startup), ptr(started)))
    throw new Error(`Couldn’t start ${command[0]}`)
  kernel.CloseHandle(input)
  const child = started[0]!
  const written = new Uint32Array(1)
  return {
    gone: () => kernel.WaitForSingleObject(child, 0) === 0,
    write: (bytes: Uint8Array) => {
      for (let at = 0; at < bytes.length; at += written[0]!)
        if (!kernel.WriteFile(ours, ptr(bytes, at), bytes.length - at, ptr(written), null)) return false
      return true
    },
  }
}

export const runCapture = async (ffmpeg: string) => {
  const screen = await openScreen()
  const encoder = await startReader([ffmpeg, ...encoding({ width: screen.width, height: screen.height })])
  const picture = new Uint8Array(screen.width * screen.height * 4)
  // Taken whole before the next is looked for: with ffmpeg behind, that's then the newest.
  while (!encoder.gone()) if (screen.next(picture) && !encoder.write(picture)) break
  process.exit(0)
}
