import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { addAppImageToDesktop, desktopEntry, outsideEnv } from '../src/linux.ts'

test('an AppImage’s entry opens its links, wherever it is', () => {
  const entry = desktopEntry('/home/k/My "apps"/100%/$Lunal.AppImage', '/i.png', 'lunal-desktop')
  expect(entry).toContain(String.raw`Exec="/home/k/My \\"apps\\"/100%%/\\$Lunal.AppImage" %U`)
  expect(entry).toContain('MimeType=x-scheme-handler/lunal-desktop;')
})

test('only an AppImage adds itself to the desktop', () => {
  const home = mkdtempSync(join(tmpdir(), 'lunal-linux-'))
  try {
    const data = join(home, '.local/share')
    addAppImageToDesktop({}, home, 'x')
    expect(() => readFileSync(join(data, 'applications/lunal.desktop'))).toThrow()
    mkdirSync(join(home, 'mount'))
    writeFileSync(join(home, 'mount/.DirIcon'), 'icon')
    addAppImageToDesktop({ APPIMAGE: '/a/Lunal.AppImage', APPDIR: join(home, 'mount') }, home, 'x')
    expect(readFileSync(join(data, 'applications/lunal.desktop'), 'utf8')).toContain('Exec="/a/Lunal.AppImage" %U')
    expect(readFileSync(join(data, 'icons/lunal.png'), 'utf8')).toBe('icon')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('other programs don’t get what an AppImage set for itself', () => {
  const env = {
    APPDIR: '/tmp/.mount_x',
    APPIMAGE: '/a',
    LD_LIBRARY_PATH: '/tmp/.mount_x/usr/lib:',
    PATH: '/tmp/.mount_x/usr/bin:/usr/bin',
    HOME: '/h',
  }
  expect(outsideEnv(env)).toEqual({ PATH: '/usr/bin', HOME: '/h' })
  expect(outsideEnv({ PATH: '/usr/bin' })).toEqual({ PATH: '/usr/bin' })
})
