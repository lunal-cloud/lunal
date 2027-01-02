import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { IconClose } from '@/icons'
import Button from '@/components/ui/Button'
import { buttonClass } from '@/components/ui/classes'
import { cx } from '@/components/ui/cx'
import { useAnnouncementViews, useMarkAnnouncement } from '@/hooks/useAnnouncements'
import { useGetMe } from '@/hooks/useMe'
import { ANNOUNCEMENTS, currentDevice, isSettled, liveAnnouncements, pickAnnouncement, type Announcement } from '@/lib/announcements'

/** On screen this long, it was seen. */
const SEEN_MS = 1000

/** Where the app opens. Elsewhere it would cover something: a task's message box, a settings page's buttons and Save bar. */
const PAGE = '/tasks/new'

/**
 * What's new, in the corner (lib/announcements.ts has the cards and who gets
 * them). `?announcement=<id>` shows one whoever you are, and counts nothing:
 * for looking at it.
 */
export default function AnnouncementCard() {
  const { data: me } = useGetMe()
  const { pathname, search } = useLocation()
  const [device] = useState(currentDevice)
  const [openedAt] = useState(Date.now)
  const previewId = new URLSearchParams(search).get('announcement')

  const views = useAnnouncementViews(me?.id, !!me && liveAnnouncements(me, device, openedAt).length > 0)
  const mark = useMarkAnnouncement(me?.id)

  // Picked once, then it stays while this page is open: having been seen would rule it out.
  const [shown, setShown] = useState<{ card: Announcement; preview: boolean } | null>(null)
  const [previewed, setPreviewed] = useState<string | null>(null)
  if (previewId && previewId !== previewed) {
    setPreviewed(previewId)
    const card = ANNOUNCEMENTS.find(({ id }) => id === previewId)
    if (card) setShown({ card, preview: true })
  } else if (!shown && !previewId && me && views.data) {
    const card = pickAnnouncement(liveAnnouncements(me, device, views.dataUpdatedAt), views.data, views.dataUpdatedAt)
    if (card) setShown({ card, preview: false })
  }
  // Its button shows a QR code here: it's done with, but stays up to be scanned.
  const [scanning, setScanning] = useState(false)

  const settled = !!shown && !shown.preview && isSettled(views.data?.find((view) => view.announcementId === shown.card.id))
  const visible = !!shown && (!settled || scanning) && pathname === PAGE
  const counts = visible && !shown.preview
  const id = shown?.card.id

  const seen = useRef<string | null>(null)
  useEffect(() => {
    if (!counts || !id || seen.current === id) return
    const timer = window.setInterval(() => {
      // Behind another tab or under a dialog, it isn't seen yet.
      if (document.hidden || document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      window.clearInterval(timer)
      seen.current = id
      mark(id, 'seen')
    }, SEEN_MS)
    return () => window.clearInterval(timer)
  }, [counts, id, mark])

  const act = (showsQr: boolean) => {
    if (!shown) return
    if (!shown.preview) mark(shown.card.id, 'clicked')
    if (showsQr) setScanning(true)
    else setShown(null)
  }
  const close = () => {
    if (!shown) return
    // After its button, it's been dealt with already.
    if (!shown.preview && !scanning) mark(shown.card.id, 'dismissed')
    setScanning(false)
    setShown(null)
  }

  return (
    <AnimatePresence>
      {visible && <Card key={shown.card.id} card={shown.card} qr={device === 'computer'} scanning={scanning} onAct={act} onClose={close} />}
    </AnimatePresence>
  )
}

function Card({
  card,
  qr,
  scanning,
  onAct,
  onClose,
}: {
  card: Announcement
  /** This device can't open the action itself: show its QR code, when it has one. */
  qr: boolean
  scanning: boolean
  onAct: (showsQr: boolean) => void
  onClose: () => void
}) {
  const reduceMotion = useReducedMotion()
  const { label, url, qr: code } = card.action
  const text = scanning && code ? code : card

  // Toasts stack above the card.
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const root = document.documentElement.style
    const measure = () => root.setProperty('--announcement-room', `${element.offsetHeight + 8}px`)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      observer.disconnect()
      root.removeProperty('--announcement-room')
    }
  }, [])

  const actionClass = buttonClass({ variant: scanning ? 'secondary' : 'primary', size: 'sm' })
  return (
    <motion.aside
      ref={ref}
      aria-label="What’s new"
      initial={{ opacity: 0, y: reduceMotion ? 0 : 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.15 } }}
      transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1], delay: 0.4 }}
      // Under the app's dialogs (z-50).
      className="fixed right-4 bottom-4 z-40 w-80 overflow-hidden rounded-xl bg-surface shadow-popover max-sm:left-4 max-sm:w-auto"
    >
      {/* A short window gets a shorter picture, so the card stays off the new task page's box. */}
      <div className={cx('relative h-[180px] bg-wash', !scanning && '[@media(height<860px)]:h-[120px]')}>
        {scanning && code ? (
          <div className="grid size-full place-items-center bg-white">
            <img src={code.image} alt="QR code" className="size-[140px]" />
          </div>
        ) : (
          <img src={card.image} alt="" className="size-full object-cover object-top" />
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          title="Close"
          className="absolute top-2 right-2 grid size-7 place-items-center rounded-full bg-black/45 text-white transition-colors hover:bg-black/65"
        >
          <IconClose className="size-3.5" />
        </button>
      </div>
      <div className="p-3.5">
        <h2 className="truncate text-sm leading-5 font-medium tracking-[-0.01em]">{text.title}</h2>
        <p className="mt-0.5 line-clamp-2 text-[13px] leading-[18px] text-fg-muted">{text.description}</p>
        <div className="mt-3">
          {qr && code && !scanning ? (
            <Button variant="primary" size="sm" onClick={() => onAct(true)}>
              {label}
            </Button>
          ) : url.startsWith('/') ? (
            <Link to={url} onClick={() => onAct(false)} className={actionClass}>
              {label}
            </Link>
          ) : (
            <a href={url} target="_blank" rel="noreferrer" onClick={() => !scanning && onAct(false)} className={actionClass}>
              {scanning ? 'Open the link here' : label}
            </a>
          )}
        </div>
      </div>
    </motion.aside>
  )
}
