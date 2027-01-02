/*
 * What's new, as a card in the corner of the app. To announce something, add
 * it to the top of ANNOUNCEMENTS with its picture in public/announcements/.
 * Once it's over it can be taken out; its id is never used again (who saw it
 * is kept by id).
 *
 * Who sees one: people who had an account before it started (to a new one
 * everything is new) and finished onboarding, on a device it's for. It's gone
 * for good once its button is pressed or it's closed, or after MAX_VIEWS.
 */

export type Device = 'computer' | 'ios' | 'android'

export interface Announcement {
  /** Lower case, with dashes. Never reused. */
  id: string
  /** One line: at most 40 characters. */
  title: string
  /** Two lines: at most 100 characters. */
  description: string
  /** 960 × 540 (shown at 320 × 180, cut to fill it). In a short window only the top two thirds show: keep what matters there, in the middle. */
  image: string
  action: {
    label: string
    /** A page of the app ("/settings/…") or a full address. */
    url: string
    /** For something to open on a phone: on a computer, the button shows this QR code in the picture's place. */
    qr?: { image: string; title: string; description: string }
  }
  /** Days as YYYY-MM-DD, in UTC. It ends as `endsAt` starts. Usually 14 days, 30 for something big. */
  startsAt: string
  endsAt: string
  /** Devices it's for; all of them when left out. */
  devices?: Device[]
}

/** Newest first. */
export const ANNOUNCEMENTS: Announcement[] = [
  {
    id: 'ios-app',
    title: 'Lunal is on iPhone',
    description: 'Start tasks, answer your agents and hear when they finish, from your phone.',
    image: '/announcements/ios-app.webp',
    action: {
      label: 'Get the app',
      url: 'https://apps.apple.com/app/id6853563014',
      qr: {
        image: '/announcements/ios-app-qr.svg',
        title: 'Scan with your iPhone',
        description: 'Point its camera at the code to open Lunal in the App Store.',
      },
    },
    startsAt: '2027-01-02',
    endsAt: '2027-02-01',
    devices: ['computer', 'ios'],
  },
]

/** What the account did with a card, from the server. */
export interface AnnouncementView {
  announcementId: string
  views: number
  lastSeenAt: string
  clickedAt: string | null
  dismissedAt: string | null
}

/** Page loads it's shown in, when it's neither pressed nor closed. */
export const MAX_VIEWS = 3
/** At most one card a day, this one again included. */
const REST_MS = 24 * 60 * 60_000

/** The ones this account could be shown now, before what it did with them is known. */
export const liveAnnouncements = (
  me: { createdAt: string; onboardedAt: string | null },
  device: Device,
  now: number,
  all: Announcement[] = ANNOUNCEMENTS,
) =>
  me.onboardedAt
    ? all.filter(
        ({ startsAt, endsAt, devices }) =>
          now >= Date.parse(startsAt) &&
          now < Date.parse(endsAt) &&
          Date.parse(me.createdAt) < Date.parse(startsAt) &&
          (!devices || devices.includes(device)),
      )
    : []

/** Pressed or closed: gone for good. */
export const isSettled = (view: AnnouncementView | undefined) => !!view && (!!view.clickedAt || !!view.dismissedAt)

/** The one to show, if any. */
export const pickAnnouncement = (live: Announcement[], views: AnnouncementView[], now: number) => {
  if (views.some((view) => now - Date.parse(view.lastSeenAt) < REST_MS)) return null
  return (
    live.find(({ id }) => {
      const view = views.find((entry) => entry.announcementId === id)
      return !isSettled(view) && (view?.views ?? 0) < MAX_VIEWS
    }) ?? null
  )
}

export const currentDevice = (): Device => {
  if (/Android/.test(navigator.userAgent)) return 'android'
  // An iPad says it's a Mac, but no Mac has a touch screen.
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)) return 'ios'
  return 'computer'
}
