// @vitest-environment jsdom
import { act, useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { draftFromEditor, editorModelPath, shownDraft } from '../src/lib/editorDraft'

const state = vi.hoisted(() => ({
  diffProps: null as null | { originalModelPath: string; modifiedModelPath: string; modified: string },
  diffRenders: [] as { originalModelPath: string; modifiedModelPath: string; modified: string }[],
  editorProps: null as null | { path: string },
  changeHandler: null as null | ((value: string) => void),
}))

const fakeRight = () => ({
  onDidChangeModelContent: (cb: (value: string) => void) => {
    state.changeHandler = cb
  },
  getValue: () => state.diffProps?.modified ?? '',
  addCommand: vi.fn(),
  onDidChangeModelContentEvent: vi.fn(),
})

vi.mock('@monaco-editor/react', () => ({
  // Like Monaco: a changed `modified` prop updates the model and fires the listener in a child effect.
  DiffEditor: function MockDiffEditor(props: {
    originalModelPath: string
    modifiedModelPath: string
    modified: string
    onMount?: (editor: unknown) => void
  }) {
    const { onMount } = props
    state.diffProps = { originalModelPath: props.originalModelPath, modifiedModelPath: props.modifiedModelPath, modified: props.modified }
    state.diffRenders.push(state.diffProps)
    const previous = useRef(props.modified)
    useEffect(() => {
      onMount?.({
        getModifiedEditor: () => fakeRight(),
        getModel: () => ({ original: { dispose: vi.fn() }, modified: { dispose: vi.fn() } }),
      })
    }, [onMount])
    useEffect(() => {
      if (previous.current === props.modified) return
      previous.current = props.modified
      state.changeHandler?.(props.modified)
    }, [props.modified])
    return null
  },
  default: function MockEditor(props: { path: string }) {
    state.editorProps = { path: props.path }
    return null
  },
}))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@/lib/editorCommands', () => ({
  addCommands: vi.fn(),
  letGo: vi.fn(),
  publishStatus: vi.fn(),
  useViewOptions: () => ({}),
}))
vi.mock('@/lib/editorState', () => ({ setActiveEditor: vi.fn() }))
vi.mock('@/lib/monaco', () => ({
  EDITOR_OPTIONS: {},
  languageFor: () => 'plaintext',
  monaco: {
    KeyMod: { CtrlCmd: 1 },
    KeyCode: { KeyS: 2 },
    Uri: { parse: (value: string) => value },
    editor: { getModel: () => null },
  },
}))
vi.mock('@/components/tasks/CodeSkeleton', () => ({ default: () => null }))

const { default: DiffCodeEditor } = await import('../src/components/tasks/DiffCodeEditor')
const { default: CodeEditor } = await import('../src/components/tasks/CodeEditor')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  state.diffProps = null
  state.diffRenders = []
  state.editorProps = null
  state.changeHandler = null
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function Harness() {
  const [saved, setSaved] = useState('A')
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <>
      <DiffCodeEditor
        taskId="t1"
        path="a.txt"
        side="working"
        original=""
        modified={shownDraft(draft, saved)}
        readOnly={false}
        sideBySide
        active
        onChange={(next) => setDraft(draftFromEditor(next, saved))}
        onSave={() => {}}
      />
      <button id="b" onClick={() => setSaved('B')}>
        B
      </button>
      <button id="c" onClick={() => setSaved('C')}>
        C
      </button>
      <output id="draft">{draft ?? 'null'}</output>
    </>
  )
}

describe('Editor model scoping and stale handlers', () => {
  test('DiffCodeEditor uses the latest onChange when a saved prop update fires from the child before parent effects', async () => {
    await act(async () => {
      root.render(<Harness />)
    })
    const click = (id: string) =>
      act(() => {
        ;(document.getElementById(id) as HTMLButtonElement).click()
      })
    await click('b')
    expect((document.getElementById('draft') as HTMLOutputElement).value).toBe('null')
    expect(state.diffProps?.modified).toBe('B')
    await click('c')
    expect((document.getElementById('draft') as HTMLOutputElement).value).toBe('null')
    expect(state.diffProps?.modified).toBe('C')
  })

  test('DiffCodeEditor scopes original and modified models per task', async () => {
    const render = (taskId: string) =>
      act(async () => {
        root.render(
          <DiffCodeEditor
            taskId={taskId}
            path="package.json"
            side="working"
            original="{}"
            modified="{}"
            readOnly={false}
            sideBySide
            active
            onChange={() => {}}
            onSave={() => {}}
          />,
        )
      })
    await render('task-a')
    const first = state.diffProps!
    expect(first.originalModelPath).toMatch(/^lunal:\/\/diff-original\/[0-9a-f]+\/[0-9a-f]+\/[0-9a-f]+\/package\.json$/)
    expect(first.modifiedModelPath).toMatch(/^lunal:\/\/diff-modified\/[0-9a-f]+\/[0-9a-f]+\/[0-9a-f]+\/package\.json$/)
    expect(first.originalModelPath).not.toBe(first.modifiedModelPath)
    await render('task-b')
    const second = state.diffProps!
    expect(second.originalModelPath).not.toBe(first.originalModelPath)
    expect(second.modifiedModelPath).not.toBe(first.modifiedModelPath)
  })

  test('DiffCodeEditor keeps working and staged diffs of one file separate', async () => {
    await act(async () => {
      root.render(
        <>
          <DiffCodeEditor
            taskId="t1"
            path="package.json"
            side="working"
            original="{}"
            modified="{}"
            readOnly={false}
            sideBySide
            active
            onChange={() => {}}
            onSave={() => {}}
          />
          <DiffCodeEditor
            taskId="t1"
            path="package.json"
            side="staged"
            original="{}"
            modified="{}"
            readOnly={false}
            sideBySide
            active
            onChange={() => {}}
            onSave={() => {}}
          />
        </>,
      )
    })
    const originals = new Set(state.diffRenders.map((entry) => entry.originalModelPath))
    const modifieds = new Set(state.diffRenders.map((entry) => entry.modifiedModelPath))
    expect(originals.size).toBe(2)
    expect(modifieds.size).toBe(2)
  })

  test('a remounted DiffCodeEditor gets fresh models, away from an earlier delayed dispose', async () => {
    const renderOne = (target: Root) =>
      act(async () => {
        target.render(
          <DiffCodeEditor
            taskId="t1"
            path="package.json"
            side="working"
            original="{}"
            modified="{}"
            readOnly={false}
            sideBySide
            active
            onChange={() => {}}
            onSave={() => {}}
          />,
        )
      })
    await renderOne(root)
    const first = state.diffProps!
    act(() => root.unmount())
    root = createRoot(container)
    await renderOne(root)
    const second = state.diffProps!
    expect(second.originalModelPath).not.toBe(first.originalModelPath)
    expect(second.modifiedModelPath).not.toBe(first.modifiedModelPath)
  })

  test('CodeEditor scopes its model per task', async () => {
    const render = (taskId: string) =>
      act(async () => {
        root.render(
          <CodeEditor taskId={taskId} path="package.json" value="{}" readOnly={false} active onChange={() => {}} onSave={() => {}} />,
        )
      })
    await render('task-a')
    const first = state.editorProps!.path
    expect(first).toBe(editorModelPath('task-a', 'package.json'))
    await render('task-b')
    expect(state.editorProps!.path).toBe(editorModelPath('task-b', 'package.json'))
    expect(state.editorProps!.path).not.toBe(first)
  })
})
