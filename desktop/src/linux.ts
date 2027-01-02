import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/* What Linux needs that other systems do by themselves. No Electron here, so the tests can cover it. */

/** An entry for the app in the desktop's list: how links (sign-in's answer) find an AppImage, which nothing installs. */
export const desktopEntry = (appImage: string, icon: string, scheme: string) => {
  // Quoted as the format asks: these four are special in quotes, a percent sign always, and a backslash in any value.
  const exec = appImage
    .replace(/["`$\\]/g, '\\$&')
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '%%')
  return `[Desktop Entry]
Type=Application
Name=Lunal
Comment=Coding agents in the cloud
Exec="${exec}" %U
Icon=${icon}
Terminal=false
Categories=Development;
StartupWMClass=lunal
MimeType=x-scheme-handler/${scheme};
`
}

/** Call before the app asks to be the one links open in. Does nothing for an installed package, which brings its own entry. */
export const addAppImageToDesktop = (env: NodeJS.ProcessEnv, home: string, scheme: string) => {
  const { APPIMAGE, APPDIR } = env
  if (!APPIMAGE || !APPDIR) return
  try {
    const data = env.XDG_DATA_HOME || join(home, '.local/share')
    const applications = join(data, 'applications')
    const icons = join(data, 'icons')
    mkdirSync(applications, { recursive: true })
    mkdirSync(icons, { recursive: true })
    const icon = join(icons, 'lunal.png')
    copyFileSync(join(APPDIR, '.DirIcon'), icon)
    writeFileSync(join(applications, 'lunal.desktop'), desktopEntry(APPIMAGE, icon, scheme))
    execFile('update-desktop-database', [applications], { env: outsideEnv(env) }, () => {})
  } catch (error) {
    console.error('Couldn’t add Lunal to the desktop:', error)
  }
}

/** The environment for other programs: without what an AppImage sets for itself, which would give them its libraries. */
export const outsideEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const { APPDIR, APPIMAGE: _image, ARGV0: _name, OWD: _folder, ...rest } = env
  if (!APPDIR) return env
  for (const name of ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']) {
    const kept = rest[name]?.split(':').filter((folder) => folder && !folder.startsWith(APPDIR))
    if (kept?.length) rest[name] = kept.join(':')
    else delete rest[name]
  }
  return rest
}
