import { expect, test } from 'vitest'
import { findEditors, type Disk } from '../src/known-editors.ts'

/** A disk with just these files. */
const diskWith = (...files: string[]): Disk => ({
  exists: (path) => files.some((file) => file === path || file.startsWith(`${path}/`)),
  list: (folder) => [
    ...new Set(files.filter((file) => file.startsWith(folder)).map((file) => file.slice(folder.length).split(/[\\/]/)[0]!)),
  ],
})
const at = (platform: string, disk: Disk, env = {}) =>
  findEditors(platform, env, platform === 'win32' ? 'C:\\Users\\k' : '/home/k', disk).map(({ name, path, goTo }) => [
    name,
    path,
    goTo && [goTo.command, ...goTo.args('FILE', 7)],
  ])

test('a Mac’s apps, with their own commands', () => {
  expect(
    at('darwin', diskWith('/Applications/Zed.app/x', '/home/k/Applications/WebStorm.app/x', '/System/Applications/TextEdit.app/x')),
  ).toEqual([
    ['Zed', '/Applications/Zed.app', ['/Applications/Zed.app/Contents/MacOS/cli', 'FILE:7']],
    ['WebStorm', '/home/k/Applications/WebStorm.app', undefined],
    ['TextEdit', '/System/Applications/TextEdit.app', undefined],
  ])
})

test('Windows programs, for this user or everyone, and the newest of several', () => {
  const code = 'C:\\Users\\k\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe'
  const storm = (version: string) => `D:\\Apps\\JetBrains\\WebStorm ${version}\\bin\\webstorm64.exe`
  const disk = diskWith(code, storm('2026.3'), storm('2026.10'), storm('2025.3'), 'C:\\Windows\\System32\\notepad.exe')
  expect(at('win32', disk, { ProgramFiles: 'D:\\Apps' })).toEqual([
    ['VS Code', code, [code, '--goto', 'FILE:7']],
    ['WebStorm', storm('2026.10'), [storm('2026.10'), '--line', '7', 'FILE']],
    ['Notepad', 'C:\\Windows\\System32\\notepad.exe', undefined],
  ])
})

test('Linux commands, outside a menu’s short PATH too', () => {
  const disk = diskWith('/opt/bin/code', '/usr/bin/zeditor', '/snap/bin/intellij-idea-ultimate', '/home/k/.local/bin/cursor')
  expect(at('linux', disk, { PATH: '/opt/bin:relative:/usr/bin' })).toEqual([
    ['VS Code', '/opt/bin/code', ['/opt/bin/code', '--goto', 'FILE:7']],
    ['Cursor', '/home/k/.local/bin/cursor', ['/home/k/.local/bin/cursor', '--goto', 'FILE:7']],
    ['Zed', '/usr/bin/zeditor', ['/usr/bin/zeditor', 'FILE:7']],
    ['IntelliJ IDEA', '/snap/bin/intellij-idea-ultimate', ['/snap/bin/intellij-idea-ultimate', '--line', '7', 'FILE']],
  ])
})
