import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconButton } from './Button'
import { cx } from './cx'
import { IconClose } from '@/icons'

const EASE = [0.22, 1, 0.36, 1] as const

/**
 * A gray tray around a white card, over a light scrim. Escape and a click on
 * the scrim close it unless `locked` (something is saving).
 */
export default function Dialog({
  open,
  onClose,
  icon,
  title,
  description,
  locked = false,
  width = 'md',
  footer,
  children,
}: {
  open: boolean
  onClose: () => void
  /** Above the title, on the left (a 40px tile). */
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  locked?: boolean
  width?: 'sm' | 'md' | 'lg'
  footer?: ReactNode
  children?: ReactNode
}) {
  // Nothing in the page until it first opens: lists hold a closed one per row.
  const [used, setUsed] = useState(open)
  if (open && !used) setUsed(true)
  if (!used) return null
  return createPortal(
    <AnimatePresence>
      {open && (
        <DialogPanel onClose={onClose} icon={icon} title={title} description={description} locked={locked} width={width} footer={footer}>
          {children}
        </DialogPanel>
      )}
    </AnimatePresence>,
    document.body,
  )
}

function DialogPanel({
  onClose,
  icon,
  title,
  description,
  locked,
  width,
  footer,
  children,
}: {
  onClose: () => void
  /** Above the title, on the left (a 40px tile). */
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  locked: boolean
  width: 'sm' | 'md' | 'lg'
  footer?: ReactNode
  children?: ReactNode
}) {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const reduceMotion = useReducedMotion()

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    // A field with autoFocus keeps it.
    if (!panelRef.current?.contains(previous)) panelRef.current?.focus()
    return () => previous?.focus?.()
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && !locked && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, locked])

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--scrim)] p-2 sm:items-center sm:p-4"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
      onMouseDown={(event) => event.target === event.currentTarget && !locked && onClose()}
    >
      <motion.div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cx(
          'roomy flex max-h-[calc(100dvh-1rem)] w-full flex-col rounded-[16px] bg-tray p-1 shadow-popover outline-none sm:max-h-[calc(100dvh-4rem)]',
          width === 'sm' ? 'max-w-[400px]' : width === 'md' ? 'max-w-[480px]' : 'max-w-[720px]',
        )}
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.98, transition: { duration: 0.14 } }}
        transition={{ duration: 0.26, ease: EASE }}
      >
        <div className="flex min-h-0 flex-1 flex-col rounded-2xl bg-surface shadow-card">
          <header className="flex shrink-0 items-start gap-3 px-5 pt-4 pb-1">
            <div className="min-w-0 flex-1 pt-1">
              {icon && <div className="mb-3">{icon}</div>}
              <h2 id={titleId} className="text-base leading-[22px] font-semibold tracking-[-0.01em]">
                {title}
              </h2>
              {description && <div className="mt-0.5 text-[13px] leading-5 text-fg-muted">{description}</div>}
            </div>
            <IconButton label="Close" size="sm" onClick={onClose} disabled={locked} className="-mr-2">
              <IconClose />
            </IconButton>
          </header>
          {children ? <div className="min-h-0 flex-1 overflow-y-auto px-5 pt-3 pb-5">{children}</div> : <div className="h-4" />}
          {footer && <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-5 py-3">{footer}</footer>}
        </div>
      </motion.div>
    </motion.div>
  )
}
