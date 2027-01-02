import { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker'
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker'
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'

/*
 * Monaco bundled with the app (no CDN). Only imported by the code and diff
 * editors, which are lazy-loaded, so none of this is in the main bundle.
 */

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === 'json') return new jsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker()
    if (label === 'typescript' || label === 'javascript') return new tsWorker()
    return new editorWorker()
  },
}

// We only have one file at a time, not the project, so imports can't resolve.
// Keep syntax errors, drop the type errors that would be noise.
for (const defaults of [monaco.languages.typescript.typescriptDefaults, monaco.languages.typescript.javascriptDefaults]) {
  defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false })
  defaults.setCompilerOptions({
    ...defaults.getCompilerOptions(),
    jsx: monaco.languages.typescript.JsxEmit.Preserve,
    allowNonTsExtensions: true,
  })
}

loader.config({ monaco })

// The TypeScript worker holds the whole compiler (about 65 MB) and, unlike the CSS, HTML and JSON
// ones, never stops by itself. A while after the last file closes it's let go; the next file starts
// a new one. Setting its options, even to the same, is what stops it.
const RELEASE_AFTER_MS = 60_000
let release: ReturnType<typeof setTimeout> | undefined
monaco.editor.onDidCreateModel(() => clearTimeout(release))
monaco.editor.onWillDisposeModel(() => {
  clearTimeout(release)
  release = setTimeout(() => {
    if (monaco.editor.getModels().length) return
    for (const defaults of [monaco.languages.typescript.typescriptDefaults, monaco.languages.typescript.javascriptDefaults]) {
      defaults.setCompilerOptions(defaults.getCompilerOptions())
    }
  }, RELEASE_AFTER_MS)
})

// The app's grays, so the editor sits in the page instead of on top of it.
monaco.editor.defineTheme('lunal-light', {
  base: 'vs',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#ffffff',
    'editor.lineHighlightBackground': '#f7f7f8',
    'editor.lineHighlightBorder': '#00000000',
    'editorLineNumber.foreground': '#b5b5b5',
    'editorLineNumber.activeForeground': '#737373',
    'editor.selectionBackground': '#dbe7ff',
    'editorIndentGuide.background1': '#f0f0f0',
    'editorWidget.border': '#e6e6e8',
    'scrollbarSlider.background': '#00000018',
    'scrollbarSlider.hoverBackground': '#0000002e',
  },
})
monaco.editor.defineTheme('lunal-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#111113',
    'editor.lineHighlightBackground': '#19191b',
    'editor.lineHighlightBorder': '#00000000',
    'editorLineNumber.foreground': '#5c5c63',
    'editorLineNumber.activeForeground': '#a1a1a6',
    'editor.selectionBackground': '#2a3a5c',
    'editorIndentGuide.background1': '#222225',
    'editorWidget.border': '#2a2a2e',
    'scrollbarSlider.background': '#ffffff14',
    'scrollbarSlider.hoverBackground': '#ffffff24',
  },
})

/** Options every editor here shares. */
export const EDITOR_OPTIONS = {
  readOnlyMessage: { value: 'Read-only while the agent is working.' },
  fontSize: 13,
  lineHeight: 20,
  fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  fontLigatures: false,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  automaticLayout: true,
  tabSize: 2,
  renderWhitespace: 'selection',
  padding: { top: 8 },
  // Editor defaults that Monaco leaves off.
  bracketPairColorization: { enabled: true },
  guides: { bracketPairs: 'active', indentation: true, highlightActiveIndentation: true },
  smoothScrolling: true,
  cursorBlinking: 'smooth',
  cursorSmoothCaretAnimation: 'on',
  mouseWheelZoom: true,
  renderLineHighlight: 'all',
  linkedEditing: true,
  folding: true,
  showFoldingControls: 'mouseover',
  matchBrackets: 'always',
  occurrencesHighlight: 'singleFile',
  formatOnPaste: false,
  scrollbar: { verticalScrollbarSize: 12, horizontalScrollbarSize: 12, useShadows: false },
  fixedOverflowWidgets: true,
} satisfies monaco.editor.IStandaloneEditorConstructionOptions

/** Monaco language id for a file name, from the extensions/filenames each language registers. */
export function languageFor(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.')) : ''
  for (const language of monaco.languages.getLanguages()) {
    if (language.filenames?.some((f) => f.toLowerCase() === name)) return language.id
    if (extension && language.extensions?.includes(extension)) return language.id
  }
  return 'plaintext'
}

export { monaco }
