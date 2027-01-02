import { expect, test, vi } from 'vitest'
import { addTerminal, adoptShells, killed, MAX_TERMINALS, withoutTerminal } from '../src/lib/terminalTabs'

vi.mock('@/lib/taskLayout', () => ({ cleanLayout: () => null }))
vi.mock('@/lib/authToken', () => ({ getAuthToken: async () => null }))

test('a new one shows, under the lowest number free, up to the most there can be', () => {
  let all = addTerminal(addTerminal(addTerminal(null)))
  expect([all.tabs.map((tab) => tab.number), all.activeId]).toEqual([[1, 2, 3], 3])
  all = addTerminal(withoutTerminal(all, 2)!)
  expect([all.tabs.map((tab) => tab.number), all.activeId]).toEqual([[1, 3, 2], 4])
  while (all.tabs.length < MAX_TERMINALS) all = addTerminal(all)
  expect(addTerminal(all)).toBe(all)
})

test('closing the one showing moves to its neighbor, and the last leaves none', () => {
  const all = addTerminal(addTerminal(null))
  expect(withoutTerminal(all, 2)).toEqual({ tabs: [all.tabs[0]], activeId: 1 })
  expect(withoutTerminal(all, 1)?.activeId).toBe(2)
  expect(withoutTerminal(addTerminal(null), 1)).toBeNull()
})

test('running shells without a tab get one, but not those just closed', () => {
  const all = addTerminal(null)
  killed.add('closed')
  const more = adoptShells(all, [all.tabs[0]!.sid, 'script', 'closed'])
  expect([more.tabs.map((tab) => tab.sid), more.activeId]).toEqual([[all.tabs[0]!.sid, 'script'], 1])
  expect(adoptShells(more, ['script'])).toBe(more)
})
