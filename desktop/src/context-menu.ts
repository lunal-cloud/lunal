import { clipboard, Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron'

/** The right-click menu a browser has and Electron leaves out. Built when it opens. */
export const attachContextMenu = (window: BrowserWindow) => {
  const { webContents } = window
  webContents.on('context-menu', (_event, params) => {
    const { editFlags, isEditable, linkURL, misspelledWord, selectionText } = params
    const items: MenuItemConstructorOptions[] = []

    if (misspelledWord) {
      for (const word of params.dictionarySuggestions) items.push({ label: word, click: () => webContents.replaceMisspelling(word) })
      items.push(
        { label: 'Learn Spelling', click: () => webContents.session.addWordToSpellCheckerDictionary(misspelledWord) },
        { type: 'separator' },
      )
    }
    if (/^(https?|mailto):/.test(linkURL)) {
      items.push({ label: 'Copy Link', click: () => clipboard.writeText(linkURL) }, { type: 'separator' })
    }
    if (isEditable) items.push({ role: 'cut', enabled: editFlags.canCut })
    if (isEditable || selectionText.trim()) items.push({ role: 'copy', enabled: editFlags.canCopy })
    if (isEditable) items.push({ role: 'paste', enabled: editFlags.canPaste }, { role: 'selectAll' })

    if (items.at(-1)?.type === 'separator') items.pop()
    if (items.length) Menu.buildFromTemplate(items).popup({ window })
  })
}
