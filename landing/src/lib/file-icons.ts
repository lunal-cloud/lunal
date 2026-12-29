// File and folder icons: the app's own (Material Icon Theme, from web/public/file-icons),
// picked by name the way the app does and inlined, with light variants where they exist.
import iconMap from '../../../web/public/file-icons/map.json'
const iconSvgs = import.meta.glob<string>('../../../web/public/file-icons/*.svg', { query: '?raw', import: 'default', eager: true })
type IconKeys = 'fileNames' | 'fileExtensions' | 'folderNames' | 'folderNamesExpanded'
const findIcon = (key: IconKeys, name: string, light: boolean) =>
  (light && (iconMap.light as Record<string, Record<string, string>>)[key]?.[name]) ||
  (iconMap as unknown as Record<string, Record<string, string>>)[key][name]
function iconFor(name: string, folder: boolean, open: boolean, light: boolean) {
  const lower = name.toLowerCase()
  if (folder)
    return findIcon(open ? 'folderNamesExpanded' : 'folderNames', lower, light) || (open ? iconMap.folderExpanded : iconMap.folder)
  const byName = findIcon('fileNames', lower, light)
  if (byName) return byName
  const parts = lower.split('.')
  for (let i = 1; i < parts.length; i++) {
    const byExtension = findIcon('fileExtensions', parts.slice(i).join('.'), light)
    if (byExtension) return byExtension
  }
  return iconMap.file
}
const dataUri = (icon: string) => `data:image/svg+xml,${encodeURIComponent(iconSvgs[`../../../web/public/file-icons/${icon}.svg`] ?? '')}`
/** An entry's icon as HTML: one `.fi` image, or `.fi-dark` and `.fi-light` where they differ. */
export function entryIcon(name: string, folder = false, open = false, extra = '') {
  const dark = iconFor(name, folder, open, false)
  const light = iconFor(name, folder, open, true)
  if (dark === light) return `<img class="fi ${extra}" src="${dataUri(dark)}" alt="" aria-hidden="true" draggable="false" />`
  return `<img class="fi fi-dark ${extra}" src="${dataUri(dark)}" alt="" aria-hidden="true" draggable="false" /><img class="fi fi-light ${extra}" src="${dataUri(light)}" alt="" aria-hidden="true" draggable="false" />`
}
