import { describe, expect, test, vi } from 'vitest'
import { cleanLayout } from '../src/lib/taskLayout'
import { NO_PANEL, openedPanel, savedPanel, withoutTool, withTool } from '../src/lib/taskPanel'

vi.mock('@/lib/api', () => ({ default: {} }))

const nothing = { files: [], pages: [], terminals: null }
const shut = { open: false, tab: 'files' as const }
const page = { id: 'p', label: 'App', icon: null, address: 'localhost:3000' }

describe('its tabs', () => {
  test('a tool opens in a tab once, at the end', () => {
    const panel = withTool(withTool(NO_PANEL, 'terminal'), 'files')
    expect(panel).toEqual({ open: false, tool: 'files', tabs: ['terminal', 'files'] })
    expect(withTool(panel, 'terminal')).toEqual({ ...panel, tool: 'terminal' })
  })

  test('closing the one showing moves to its neighbor; the last leaves none', () => {
    const panel = { open: true, tool: 'files' as const, tabs: ['terminal' as const, 'files' as const, 'desktop' as const] }
    expect(withoutTool(panel, 'files').tool).toBe('desktop')
    expect(withoutTool({ ...panel, tool: 'desktop' }, 'desktop').tool).toBe('files')
    expect(withoutTool(panel, 'terminal')).toEqual({ open: true, tool: 'files', tabs: ['files', 'desktop'] })
    expect(withoutTool({ open: true, tool: 'files', tabs: ['files'] }, 'files')).toEqual({ open: true, tool: null, tabs: [] })
  })
})

describe('coming back', () => {
  test('as it was saved, open or shut, with tabs or without', () => {
    for (const panel of [
      NO_PANEL,
      { ...NO_PANEL, open: true },
      { open: true, tool: 'desktop' as const, tabs: ['files' as const, 'desktop' as const] },
      { open: false, tool: 'terminal' as const, tabs: ['terminal' as const, 'changes' as const] },
    ])
      expect(openedPanel({ ...nothing, ...savedPanel(panel, true, null) }, true)).toEqual(panel)
  })

  test('from before it had tabs: what was showing, and what still has something open', () => {
    expect(openedPanel({ ...nothing, view: 'chat', sidebar: shut }, true)).toEqual(NO_PANEL)
    expect(openedPanel({ ...nothing, pages: [page], view: 'chat', sidebar: { open: true, tab: 'changes' } }, true)).toEqual({
      open: true,
      tool: 'changes',
      tabs: ['changes', 'browser'],
    })
    expect(openedPanel({ ...nothing, pages: [page], view: 'browser', sidebar: shut }, true)).toEqual({
      open: true,
      tool: 'browser',
      tabs: ['browser'],
    })
  })

  test('starts shut on a small screen, without forgetting it was open', () => {
    const saved = {
      ...nothing,
      view: 'chat' as const,
      sidebar: shut,
      panel: { open: true, tool: 'files' as const, tabs: ['files' as const] },
    }
    const panel = openedPanel(saved, false)
    expect(panel.open).toBe(false)
    expect(savedPanel(panel, false, saved).panel).toEqual(saved.panel)
  })

  test('tabs it doesn’t know, twice, or for a browser without pages are dropped', () => {
    const clean = cleanLayout({ panel: { open: true, tool: 'browser', tabs: ['files', 'files', 'browser', 'games'] } })
    expect(clean?.panel).toEqual({ open: true, tool: 'files', tabs: ['files'] })
  })
})
