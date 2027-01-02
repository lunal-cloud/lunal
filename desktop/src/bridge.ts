/** The names main and the preload script talk under. */
export const CHANNELS = {
  appearance: 'lunal:appearance',
  open: 'lunal:open',
  returned: 'lunal:returned',
  windowButtons: 'lunal:window-buttons',
  editors: 'lunal:editors',
  chooseEditor: 'lunal:choose-editor',
  browseForEditor: 'lunal:browse-for-editor',
  openFiles: 'lunal:open-files',
  keptFiles: 'lunal:kept-files',
  fileSaved: 'lunal:file-saved',
  settleFile: 'lunal:settle-file',
  checkFiles: 'lunal:check-files',
  update: 'lunal:update',
  restartToUpdate: 'lunal:restart-to-update',
} as const

export interface Appearance {
  theme: 'light' | 'dark' | 'system'
  /** The window's color behind the page, as CSS `rgb(…)`. */
  background: string
}

/** What it may be: it comes from the page. */
export const isAppearance = (value: unknown): value is Appearance => {
  if (!value || typeof value !== 'object') return false
  const { theme, background } = value as Partial<Appearance>
  return (
    (theme === 'light' || theme === 'dark' || theme === 'system') &&
    typeof background === 'string' &&
    /^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/.test(background)
  )
}
