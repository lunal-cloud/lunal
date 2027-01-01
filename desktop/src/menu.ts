import { app, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import { askForUpdate } from './updates.ts'
import { showWindow, zoomBy } from './window.ts'

const mac = process.platform === 'darwin'

/** The menu bar (on Windows and Linux, shown by Alt). The app's own shortcuts are the web app's; these are the ones an app is expected to have. */
export const setMenu = () => {
  const update: MenuItemConstructorOptions[] = app.isPackaged ? [{ label: 'Check for Updates…', click: () => void askForUpdate() }] : []
  const settings: MenuItemConstructorOptions = { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => showWindow('/settings') }
  const separator: MenuItemConstructorOptions = { type: 'separator' }

  const menus: MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        { label: 'New Task', accelerator: 'CmdOrCtrl+N', click: () => showWindow('/tasks/new') },
        separator,
        ...(mac ? [{ role: 'close' as const }] : [settings, separator, { role: 'quit' as const }]),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }]),
        separator,
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => zoomBy(0) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => zoomBy(1) },
        // The same key without Shift.
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', visible: false, acceleratorWorksWhenHidden: true, click: () => zoomBy(1) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => zoomBy(-1) },
        separator,
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Changelog', click: () => void shell.openExternal('https://lunal.cloud/changelog') },
        { label: 'Discord', click: () => void shell.openExternal('https://discord.gg/3jJSy3HWX9') },
        ...(mac ? [] : [separator, ...update, { role: 'about' as const }]),
      ],
    },
  ]
  // A Mac's first menu is the app's own.
  if (mac)
    menus.unshift({
      label: app.name,
      submenu: [
        { role: 'about' },
        ...update,
        separator,
        settings,
        separator,
        { role: 'services' },
        separator,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        separator,
        { role: 'quit' },
      ],
    })
  Menu.setApplicationMenu(Menu.buildFromTemplate(menus))
}
