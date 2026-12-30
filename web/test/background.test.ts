import { beforeEach, describe, expect, it, vi } from 'vitest'

const KEY = 'lunal.background'
let store: Record<string, string>

beforeEach(() => {
  store = {}
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => void (store[key] = value),
  })
})

/** The background after a page load, and the module to change it. */
const load = async () => {
  vi.resetModules()
  return import('../src/lib/background')
}

describe('the background', () => {
  it('is the dots for someone who never picked one', async () => {
    expect((await load()).getBackground().style).toBe('dots')
  })

  it('is what was picked before the season', async () => {
    store[KEY] = JSON.stringify({ style: 'plain', color: '#0095FF' })
    expect((await load()).getBackground()).toEqual({ style: 'plain', color: '#0095FF' })
  })

  it('is what was picked during the season', async () => {
    store[KEY] = JSON.stringify({ style: 'image', color: '#0095FF', season: 'christmas-2026' })
    expect((await load()).getBackground()).toEqual({ style: 'image', color: '#0095FF' })
  })

  it('goes back to the dots from a Christmas saved in the season, keeping their color', async () => {
    for (const season of [undefined, 'christmas-2026']) {
      store[KEY] = JSON.stringify({ style: 'christmas', color: '#0095FF', season })
      expect((await load()).getBackground()).toEqual({ style: 'dots', color: '#0095FF' })
    }
  })

  it('stays Christmas when picked after the season', async () => {
    ;(await load()).setBackground({ style: 'christmas' })
    expect((await load()).getBackground().style).toBe('christmas')
  })
})
