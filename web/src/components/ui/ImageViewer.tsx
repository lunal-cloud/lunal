import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconClose } from '@/icons'

const EASE = [0.22, 1, 0.36, 1] as const

/**
 * A picture shown large over the page, zooming in from where it was. The ×,
 * Escape or a click outside the picture closes it.
 */
export default function ImageViewer({ src, alt, open, onClose }: { src: string; alt: string; open: boolean; onClose: () => void }) {
  // Nothing in the page until it first opens: every picture in a chat has one.
  const [used, setUsed] = useState(open)
  if (open && !used) setUsed(true)
  if (!used) return null
  return createPortal(<AnimatePresence>{open && <Viewer src={src} alt={alt} onClose={onClose} />}</AnimatePresence>, document.body)
}

function Viewer({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const reduceMotion = useReducedMotion()
  const closeRef = useRef<HTMLButtonElement>(null)
  // The latest onClose, so a parent re-render doesn't redo the effect (and move focus).
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  })

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Only the viewer closes, not what's under it.
      event.stopPropagation()
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      previous?.focus?.()
    }
  }, [])

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm sm:p-12"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.18, ease: 'easeOut' }}
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <motion.img
        src={src}
        alt={alt}
        draggable={false}
        className="max-h-full max-w-full rounded-[12px] object-contain shadow-popover"
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96, transition: { duration: 0.14 } }}
        transition={{ duration: 0.24, ease: EASE }}
      />
      <button
        ref={closeRef}
        type="button"
        aria-label="Close"
        title="Close (Esc)"
        onClick={onClose}
        className="absolute top-4 right-4 flex size-9 items-center justify-center rounded-full bg-white/10 text-white/80 transition-colors outline-none hover:bg-white/20 hover:text-white focus-visible:ring-2 focus-visible:ring-white/50"
      >
        <IconClose className="size-4" />
      </button>
    </motion.div>
  )
}
