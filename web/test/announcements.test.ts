import { existsSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import {
  ANNOUNCEMENTS,
  liveAnnouncements,
  MAX_VIEWS,
  pickAnnouncement,
  type Announcement,
  type AnnouncementView,
} from '../src/lib/announcements.ts'

const card = (id: string, over: Partial<Announcement> = {}): Announcement => ({
  id,
  title: id,
  description: '',
  image: '',
  action: { label: 'Open', url: '/settings' },
  startsAt: '2027-01-10',
  endsAt: '2027-01-24',
  ...over,
})
const view = (announcementId: string, over: Partial<AnnouncementView> = {}): AnnouncementView => ({
  announcementId,
  views: 1,
  lastSeenAt: '2027-01-11T00:00:00Z',
  clickedAt: null,
  dismissedAt: null,
  ...over,
})
const me = { createdAt: '2026-12-01T00:00:00Z', onboardedAt: '2026-12-01T01:00:00Z' }
const now = Date.parse('2027-01-15T12:00:00Z')

describe('who an announcement is for', () => {
  const ids = (user: typeof me | (Omit<typeof me, 'onboardedAt'> & { onboardedAt: null }), at = now, over = {}) =>
    liveAnnouncements(user, 'computer', at, [card('a', over)]).map(({ id }) => id)

  test('only between its days', () => {
    expect(ids(me)).toEqual(['a'])
    expect(ids(me, Date.parse('2027-01-09T23:59:59Z'))).toEqual([])
    expect(ids(me, Date.parse('2027-01-24T00:00:00Z'))).toEqual([])
  })
  test('not accounts made since it started, nor before onboarding is done', () => {
    expect(ids({ ...me, createdAt: '2027-01-10T00:00:00Z' })).toEqual([])
    expect(ids({ ...me, onboardedAt: null })).toEqual([])
  })
  test('only on its devices', () => {
    expect(ids(me, now, { devices: ['ios'] })).toEqual([])
    expect(ids(me, now, { devices: ['ios', 'computer'] })).toEqual(['a'])
  })
})

describe('which one is shown', () => {
  const pick = (views: AnnouncementView[], at = now) => pickAnnouncement([card('new'), card('old')], views, at)?.id ?? null

  test('the newest, then the next once that one is dealt with', () => {
    expect(pick([])).toBe('new')
    expect(pick([view('new', { clickedAt: '2027-01-11T00:00:00Z' })])).toBe('old')
    expect(pick([view('new', { dismissedAt: '2027-01-11T00:00:00Z' })])).toBe('old')
  })
  test('again on another visit, until it was shown often enough', () => {
    expect(pick([view('new', { views: MAX_VIEWS - 1 })])).toBe('new')
    expect(pick([view('new', { views: MAX_VIEWS })])).toBe('old')
  })
  test('at most one a day', () => {
    const closed = view('new', { dismissedAt: '2027-01-15T00:00:00Z', lastSeenAt: '2027-01-15T00:00:00Z' })
    expect(pick([closed])).toBeNull()
    expect(pick([closed], now + 12 * 60 * 60_000)).toBe('old')
  })
})

test('every announcement fits its card', () => {
  expect(new Set(ANNOUNCEMENTS.map(({ id }) => id)).size).toBe(ANNOUNCEMENTS.length)
  const isFile = (path: string) => existsSync(new URL(`../public${path}`, import.meta.url))
  for (const { id, title, description, image, action, startsAt, endsAt } of ANNOUNCEMENTS) {
    expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    for (const text of [{ title, description }, ...(action.qr ? [action.qr] : [])]) {
      expect(text.title.length, text.title).toBeLessThanOrEqual(40)
      expect(text.description.length, text.description).toBeLessThanOrEqual(100)
    }
    for (const path of [image, ...(action.qr ? [action.qr.image] : [])]) expect(isFile(path), path).toBe(true)
    expect(Date.parse(startsAt)).toBeLessThan(Date.parse(endsAt))
  }
})
