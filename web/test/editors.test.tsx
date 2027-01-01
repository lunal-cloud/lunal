// @vitest-environment jsdom
import { act, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  let state = { saved: 'saved', pending: false }
  const emit = () => {
    state = { ...state }
    for (const listener of listeners) listener()
  }
  const calls: { path: string; content: string }[] = []
  return {
    calls,
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set: (saved: string) => {
      state = { ...state, saved }
      emit()
    },
    setPending: (pending: boolean) => {
      state = { ...state, pending }
      emit()
    },
    reset: () => {
      state = { saved: 'saved', pending: false }
      calls.length = 0
      emit()
    },
    request: async (_content: string, _previous: string) => {},
    mutateAsync: async (input: { path: string; content: string }) => {
      calls.push(input)
      const previous = state.saved
      state = { ...state, pending: true }
      emit()
      state = { ...state, saved: input.content }
      emit()
      try {
        await store.request(input.content, previous)
        state = { ...state, pending: false }
        emit()
      } catch (error) {
        state = { ...state, saved: previous, pending: false }
        emit()
        throw error
      }
    },
  }
})

vi.mock('@/hooks/useTasks', () => ({
  useTaskFile: () => {
    const state = useSyncExternalStore(store.subscribe, store.get)
    return {
      data: { kind: 'text', content: state.saved, mime: 'text/plain', size: state.saved.length, tooLarge: false },
      isLoading: false,
      isError: false,
      error: null,
    }
  },
  useSaveTaskFile: () => {
    const state = useSyncExternalStore(store.subscribe, store.get)
    return { isPending: state.pending, mutateAsync: store.mutateAsync }
  },
  useGitFile: (_taskId: string, _path: string, _ref: string, enabled = true) =>
    enabled
      ? { data: { content: 'base', binary: false, tooLarge: false }, isLoading: false, error: null }
      : { data: undefined, isLoading: false, error: null },
}))
vi.mock('@/components/tasks/editorActions', () => ({ useEditorActions: () => null }))
vi.mock('@/components/tasks/fileBits', () => ({ Breadcrumbs: () => null }))
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/components/tasks/CodeEditor', () => ({
  default: (props: { value: string; onChange: (value: string) => void }) => (
    <textarea data-testid="file-editor" value={props.value} onChange={(event) => props.onChange(event.target.value)} />
  ),
}))
vi.mock('@/components/tasks/DiffCodeEditor', () => ({
  // Like Monaco: the model keeps local edits until the `modified` prop changes, then syncs and echoes it.
  default: function MockDiffCodeEditor(props: { modified: string; onChange: (value: string) => void; onSave: () => void }) {
    const { modified, onChange } = props
    const [value, setValue] = useState(modified)
    const previous = useRef(modified)
    useEffect(() => {
      if (previous.current === modified) return
      previous.current = modified
      setValue(modified)
      onChange(modified)
    }, [modified, onChange])
    return (
      <textarea
        data-testid="diff-editor"
        value={value}
        onChange={(event) => {
          setValue(event.target.value)
          props.onChange(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === 's' && event.metaKey) props.onSave()
        }}
      />
    )
  },
}))

const { default: FileViewer } = await import('../src/components/tasks/FileViewer')
const { default: DiffViewer } = await import('../src/components/tasks/DiffViewer')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  URL.createObjectURL = vi.fn(() => 'blob:test')
  URL.revokeObjectURL = vi.fn()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  store.reset()
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const type = (editor: HTMLTextAreaElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, value)
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  })

const typeFast = (editor: HTMLTextAreaElement, values: string[]) =>
  act(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    for (const value of values) {
      set.call(editor, value)
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })

const button = (label: string) => [...container.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === label)

const renderFile = () =>
  act(async () => {
    root.render(<FileViewer taskId="t1" path="a.txt" readOnly={false} active onDirtyChange={() => {}} />)
  })

const renderDiff = () =>
  act(async () => {
    root.render(
      <DiffViewer taskId="t1" path="a.txt" side="working" readOnly={false} active onDirtyChange={() => {}} onOpenFile={() => {}} />,
    )
  })

const renderBoth = () =>
  act(async () => {
    root.render(
      <>
        <FileViewer taskId="t1" path="a.txt" readOnly={false} active onDirtyChange={() => {}} />
        <DiffViewer taskId="t1" path="a.txt" side="working" readOnly={false} active onDirtyChange={() => {}} onOpenFile={() => {}} />
      </>,
    )
  })

const editor = (testId: string) => container.querySelector(`[data-testid="${testId}"]`) as HTMLTextAreaElement

describe('Editor views', () => {
  test('FileViewer keeps text typed while a save is pending and stays dirty', async () => {
    let finishSave!: () => void
    store.request = () => new Promise<void>((resolve) => (finishSave = resolve))
    await renderFile()
    await vi.waitFor(() => expect(container.querySelector('[data-testid="file-editor"]')).toBeTruthy())
    const file = editor('file-editor')
    await type(file, 'first edit')
    await act(async () => {
      button('Save')!.click()
    })
    expect(store.calls).toEqual([{ path: 'a.txt', content: 'first edit' }])
    expect(store.get().pending).toBe(true)
    await type(file, 'typed during save')
    await act(async () => {
      finishSave()
    })
    expect(file.value).toBe('typed during save')
    expect(store.get().saved).toBe('first edit') // the optimistic cache only holds what was sent
    expect(button('Save')).toBeTruthy()
  })

  test('a failed FileViewer save keeps the draft and the rolled-back text is not lost', async () => {
    let rejectSave!: (error: Error) => void
    store.request = () => new Promise<void>((_resolve, reject) => (rejectSave = reject))
    await renderFile()
    await vi.waitFor(() => expect(container.querySelector('[data-testid="file-editor"]')).toBeTruthy())
    const file = editor('file-editor')
    await type(file, 'B')
    await act(async () => {
      button('Save')!.click()
    })
    expect(store.get().pending).toBe(true)
    // A real change while the save is pending, then back to the sent text.
    await type(file, 'BC')
    await type(file, 'B')
    await act(async () => {
      rejectSave(new Error('no network'))
    })
    await vi.waitFor(() => expect(store.get().pending).toBe(false))
    expect(store.get().saved).toBe('saved') // rolled back
    expect(file.value).toBe('B')
    expect(button('Save')).toBeTruthy()
  })

  test('a failed FileViewer save typed back to the saved text leaves no ghost draft', async () => {
    let rejectSave!: (error: Error) => void
    store.request = () => new Promise<void>((_resolve, reject) => (rejectSave = reject))
    await renderFile()
    await vi.waitFor(() => expect(container.querySelector('[data-testid="file-editor"]')).toBeTruthy())
    const file = editor('file-editor')
    await type(file, 'B')
    await act(async () => {
      button('Save')!.click()
    })
    expect(store.get().pending).toBe(true)
    await type(file, 'saved') // back to the text from before the save
    await act(async () => {
      rejectSave(new Error('no network'))
    })
    await vi.waitFor(() => expect(store.get().pending).toBe(false))
    expect(store.get().saved).toBe('saved')
    expect(file.value).toBe('saved')
    expect(button('Save')).toBeFalsy() // no ghost draft
    // The agent's later write shows through.
    await act(async () => store.set('newer from agent'))
    expect(file.value).toBe('newer from agent')
    expect(button('Save')).toBeFalsy()
  })

  test('DiffViewer Revert restores the saved text without leaving a ghost draft', async () => {
    await renderDiff()
    await vi.waitFor(() => expect(container.querySelector('[data-testid="diff-editor"]')).toBeTruthy())
    const diff = editor('diff-editor')
    expect(diff.value).toBe('saved')
    await type(diff, 'edited')
    expect(button('Revert')).toBeTruthy()
    await act(async () => {
      button('Revert')!.click()
    })
    expect(diff.value).toBe('saved')
    // External saved updates then show through (no stale draft kept).
    await act(async () => store.set('newer from agent'))
    expect(diff.value).toBe('newer from agent')
    await act(async () => store.set('newer still'))
    expect(diff.value).toBe('newer still')
    expect(button('Save')).toBeFalsy()
  })

  test('FileViewer Revert restores the saved text', async () => {
    await renderFile()
    await vi.waitFor(() => expect(container.querySelector('[data-testid="file-editor"]')).toBeTruthy())
    const file = editor('file-editor')
    await type(file, 'changed')
    await act(async () => {
      button('Revert')!.click()
    })
    expect(file.value).toBe('saved')
  })

  test('DiffViewer keeps text typed while a save is pending and stays dirty', async () => {
    let finishSave!: () => void
    store.request = () => new Promise<void>((resolve) => (finishSave = resolve))
    await renderDiff()
    await vi.waitFor(() => expect(container.querySelector('[data-testid="diff-editor"]')).toBeTruthy())
    const diff = editor('diff-editor')
    await type(diff, 'first edit')
    await act(async () => {
      button('Save')!.click()
    })
    expect(store.calls).toEqual([{ path: 'a.txt', content: 'first edit' }])
    expect(store.get().pending).toBe(true)
    await type(diff, 'typed during save')
    await act(async () => {
      finishSave()
    })
    expect(diff.value).toBe('typed during save')
    expect(store.get().saved).toBe('first edit') // the optimistic cache only holds what was sent
    expect(button('Save')).toBeTruthy()
  })

  test('a failed DiffViewer save keeps the draft and the rolled-back text is not lost', async () => {
    let rejectSave!: (error: Error) => void
    store.request = () => new Promise<void>((_resolve, reject) => (rejectSave = reject))
    await renderDiff()
    await vi.waitFor(() => expect(container.querySelector('[data-testid="diff-editor"]')).toBeTruthy())
    const diff = editor('diff-editor')
    await type(diff, 'B')
    await act(async () => {
      button('Save')!.click()
    })
    expect(store.get().pending).toBe(true)
    await type(diff, 'BC')
    await type(diff, 'B')
    await act(async () => {
      rejectSave(new Error('no network'))
    })
    await vi.waitFor(() => expect(store.get().pending).toBe(false))
    expect(store.get().saved).toBe('saved')
    expect(diff.value).toBe('B')
    expect(button('Save')).toBeTruthy()
  })

  test('a failed DiffViewer save typed back to the saved text leaves no ghost draft', async () => {
    let rejectSave!: (error: Error) => void
    store.request = () => new Promise<void>((_resolve, reject) => (rejectSave = reject))
    await renderDiff()
    await vi.waitFor(() => expect(container.querySelector('[data-testid="diff-editor"]')).toBeTruthy())
    const diff = editor('diff-editor')
    await type(diff, 'B')
    await act(async () => {
      button('Save')!.click()
    })
    expect(store.get().pending).toBe(true)
    await type(diff, 'saved')
    await act(async () => {
      rejectSave(new Error('no network'))
    })
    await vi.waitFor(() => expect(store.get().pending).toBe(false))
    expect(store.get().saved).toBe('saved')
    expect(diff.value).toBe('saved')
    expect(button('Save')).toBeFalsy()
    await act(async () => store.set('newer from agent'))
    expect(diff.value).toBe('newer from agent')
    expect(button('Save')).toBeFalsy()
  })

  // Smoke test: the mock doesn't model how DiffEditor applies prop changes, so
  // this passes on main too. It only checks rapid input doesn't lose characters.
  test('fast typing keeps every character in both viewers', async () => {
    await renderBoth()
    await vi.waitFor(() => expect(container.querySelector('[data-testid="file-editor"]')).toBeTruthy())
    const file = editor('file-editor')
    const diff = editor('diff-editor')
    typeFast(file, ['a', 'ab', 'abc'])
    typeFast(diff, ['a', 'ab', 'abc'])
    expect(file.value).toBe('abc')
    expect(diff.value).toBe('abc')
    expect(button('Save')).toBeTruthy()
    expect(button('Revert')).toBeTruthy()
  })
})
