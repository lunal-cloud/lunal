import { posix, win32 } from 'node:path'

/*
 * The editors Lunal looks for, and where each system keeps them. No Electron
 * here, so the tests can cover every system on any of them.
 */

type GoTo = (file: string, line: number) => string[]

interface Known {
  name: string
  /** How its command takes a file and a line. Without it, files open at their top. */
  goTo?: GoTo
  /** The app's name in an Applications folder, and its own command inside it (`goTo` needs one there). */
  mac?: [app: string, command?: string]
  /** Its program, under a programs folder. `*`: a folder's version ("WebStorm 2026.3"). */
  windows?: string[]
  /** Its command, as distributions, Snap and Flatpak name it. */
  linux?: string[]
}

/** An editor on this computer. `path` is its id too: the app, program or command that opens files. */
export interface Found {
  name: string
  path: string
  goTo?: { command: string; args: GoTo }
}

/** What's asked of the disk. */
export interface Disk {
  exists: (path: string) => boolean
  /** The names in a folder; none when it isn't there. */
  list: (folder: string) => string[]
}

const option: GoTo = (file, line) => ['--goto', `${file}:${line}`]
const colon: GoTo = (file, line) => [`${file}:${line}`]
const before: GoTo = (file, line) => ['--line', String(line), file]

const vscode = (name: string, app: string, command: string, windows: string, linux: string[]): Known => ({
  name,
  goTo: option,
  mac: [app, `Contents/Resources/app/bin/${command}`],
  windows: [windows],
  linux,
})
const jetbrains = (name: string, command: string, { mac = name, windows = name, snaps = [command] as string[] } = {}): Known => ({
  name,
  goTo: before,
  mac: [mac],
  // From its installer, and from JetBrains Toolbox.
  windows: [`JetBrains\\${windows}*\\bin\\${command}64.exe`, `${windows}*\\bin\\${command}64.exe`],
  linux: [command, ...snaps],
})

const KNOWN: Known[] = [
  vscode('VS Code', 'Visual Studio Code', 'code', 'Microsoft VS Code\\Code.exe', ['code', 'com.visualstudio.code']),
  vscode('VS Code Insiders', 'Visual Studio Code - Insiders', 'code', 'Microsoft VS Code Insiders\\Code - Insiders.exe', ['code-insiders']),
  vscode('Cursor', 'Cursor', 'cursor', 'cursor\\Cursor.exe', ['cursor']),
  vscode('Windsurf', 'Windsurf', 'windsurf', 'Windsurf\\Windsurf.exe', ['windsurf']),
  vscode('Kiro', 'Kiro', 'code', 'Kiro\\Kiro.exe', ['kiro']),
  vscode('VSCodium', 'VSCodium', 'codium', 'VSCodium\\VSCodium.exe', ['codium', 'com.vscodium.codium']),
  // Some distributions call its command zeditor: another program has the name.
  {
    name: 'Zed',
    goTo: colon,
    mac: ['Zed', 'Contents/MacOS/cli'],
    windows: ['Zed\\bin\\zed.exe'],
    linux: ['zed', 'zeditor', 'dev.zed.Zed'],
  },
  {
    name: 'Sublime Text',
    goTo: colon,
    mac: ['Sublime Text', 'Contents/SharedSupport/bin/subl'],
    windows: ['Sublime Text\\sublime_text.exe'],
    linux: ['subl', 'com.sublimetext.three'],
  },
  jetbrains('WebStorm', 'webstorm'),
  jetbrains('IntelliJ IDEA', 'idea', { windows: 'IntelliJ IDEA', snaps: ['intellij-idea-ultimate', 'intellij-idea-community'] }),
  { name: 'IntelliJ IDEA CE', mac: ['IntelliJ IDEA CE'] },
  jetbrains('PyCharm', 'pycharm', { snaps: ['pycharm-professional', 'pycharm-community'] }),
  { name: 'PyCharm CE', mac: ['PyCharm CE'] },
  jetbrains('GoLand', 'goland'),
  jetbrains('PhpStorm', 'phpstorm'),
  jetbrains('RubyMine', 'rubymine'),
  jetbrains('RustRover', 'rustrover'),
  { name: 'Nova', mac: ['Nova'] },
  { name: 'Xcode', mac: ['Xcode'] },
  { name: 'BBEdit', mac: ['BBEdit'] },
  { name: 'TextMate', mac: ['TextMate'] },
  { name: 'CotEditor', mac: ['CotEditor'] },
  { name: 'MacVim', mac: ['MacVim'] },
  { name: 'Notepad++', goTo: (file, line) => [`-n${line}`, file], windows: ['Notepad++\\notepad++.exe'] },
  { name: 'Kate', goTo: before, linux: ['kate', 'org.kde.kate'] },
  { name: 'gedit', goTo: (file, line) => [`+${line}`, file], linux: ['gedit', 'org.gnome.gedit'] },
  { name: 'Text Editor', linux: ['gnome-text-editor', 'org.gnome.TextEditor'] },
  { name: 'TextEdit', mac: ['TextEdit'] },
  { name: 'Notepad', windows: ['notepad.exe'] },
]

/** The first of these places that's there, with each `*` standing for the rest of a folder's name. */
const firstPlace = (places: string[], { exists, list }: Disk) => {
  for (const place of places) {
    const star = place.indexOf('*')
    if (star === -1) {
      if (exists(place)) return place
      continue
    }
    const from = place.lastIndexOf('\\', star) + 1
    const [folder, start, rest] = [place.slice(0, from), place.slice(from, star), place.slice(star + 1)]
    // The newest version, by its name.
    const names = list(folder).filter((name) => name.startsWith(start))
    const found = names
      .toSorted((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .map((name) => folder + name + rest)
      .find(exists)
    if (found) return found
  }
  return null
}

/** The editors on a computer, in the order they're offered. */
export const findEditors = (platform: string, env: NodeJS.ProcessEnv, home: string, disk: Disk): Found[] => {
  const look = (known: Known): Found | null => {
    const { name, goTo } = known
    if (platform === 'darwin') {
      if (!known.mac) return null
      const [app, command] = known.mac
      const folders = ['/Applications', posix.join(home, 'Applications'), '/System/Applications']
      const path = folders.map((folder) => posix.join(folder, `${app}.app`)).find(disk.exists)
      return path ? { name, path, goTo: goTo && command ? { command: posix.join(path, command), args: goTo } : undefined } : null
    }
    let path: string | null
    if (platform === 'win32') {
      const local = env.LOCALAPPDATA ?? win32.join(home, 'AppData', 'Local')
      const folders = [
        win32.join(local, 'Programs'),
        env.ProgramFiles ?? 'C:\\Program Files',
        env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
        win32.join(env.SystemRoot ?? 'C:\\Windows', 'System32'),
      ]
      path = firstPlace(
        (known.windows ?? []).flatMap((place) => folders.map((folder) => `${folder}\\${place}`)),
        disk,
      )
    } else {
      // An app started from a menu has a shorter PATH than a terminal's.
      const folders = [
        ...(env.PATH ?? '').split(':').filter((folder) => folder.startsWith('/')),
        posix.join(home, '.local/bin'),
        posix.join(home, '.local/share/JetBrains/Toolbox/scripts'),
        '/usr/local/bin',
        '/usr/bin',
        '/snap/bin',
        '/var/lib/flatpak/exports/bin',
        posix.join(home, '.local/share/flatpak/exports/bin'),
      ]
      path = firstPlace(
        (known.linux ?? []).flatMap((command) => folders.map((folder) => posix.join(folder, command))),
        disk,
      )
    }
    return path ? { name, path, goTo: goTo && { command: path, args: goTo } } : null
  }
  return KNOWN.flatMap((known) => look(known) ?? [])
}
