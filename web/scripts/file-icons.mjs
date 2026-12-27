// File and folder icons for the file tree, from Material Icon Theme
// (material-icon-theme): copies its SVGs to public/file-icons and writes
// public/file-icons/map.json, which icon goes with which file and folder name.
// Both are generated, not committed: runs on install and before builds.
import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const { generateManifest } = require('material-icon-theme')
const icons = join(dirname(require.resolve('material-icon-theme/package.json')), 'icons')
const publicDir = new URL('../public/file-icons', import.meta.url)
mkdirSync(publicDir, { recursive: true })
cpSync(icons, publicDir, { recursive: true })
const manifest = generateManifest()

// Icon ids are file paths in the package; keep just the file's name.
const icon = (id) =>
  manifest.iconDefinitions[id].iconPath
    .split('/')
    .pop()
    .replace(/\.svg$/, '')
const names = (map = {}) => Object.fromEntries(Object.entries(map).map(([key, id]) => [key, icon(id)]))
const maps = (source) => ({
  fileNames: names(source.fileNames),
  fileExtensions: names(source.fileExtensions),
  folderNames: names(source.folderNames),
  folderNamesExpanded: names(source.folderNamesExpanded),
})

const out = {
  file: icon(manifest.file),
  folder: icon(manifest.folder),
  folderExpanded: icon(manifest.folderExpanded),
  ...maps(manifest),
  light: maps(manifest.light ?? {}),
}
writeFileSync(new URL('../public/file-icons/map.json', import.meta.url), JSON.stringify(out))
console.log('file icons: public/file-icons')
