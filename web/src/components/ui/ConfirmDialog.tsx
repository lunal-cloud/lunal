import { useEffect, useRef, useState, type ReactNode } from 'react'
import Button from './Button'
import Dialog from './Dialog'

export interface ConfirmOptions {
  title: string
  description?: ReactNode
  /** The button that goes ahead: "Delete", "Remove", "Force push"… */
  confirmLabel?: string
  /** The other one, for a question whose "no" does something too. */
  cancelLabel?: string
  /** Red when it destroys something (the default); `false` for a plain primary button. */
  danger?: boolean
  /** Nobody asked for it just now (a file came back from an editor): waits its turn, and isn't cancelled by another question. */
  wait?: boolean
}

type Request = ConfirmOptions & { resolve: (yes: boolean) => void }

/**
 * The mounted host's opener. Kept on globalThis so a hot-reloaded copy of this module (in dev)
 * still finds the host the page mounted, instead of falling back to the browser's dialog.
 */
const registry = globalThis as typeof globalThis & { __lunalConfirm?: ((request: Request) => void) | null }

/**
 * Asks before doing something, in the app's own dialog (not the browser's):
 * `if (!(await confirm({ title: 'Remove "claude"?', confirmLabel: 'Remove' }))) return`.
 * Resolves true for the confirm button; false for Cancel, Escape or a click outside.
 */
export const confirm = (options: ConfirmOptions) =>
  new Promise<boolean>((resolve) => {
    // Before the app has mounted its host (it always has, in practice): the browser's own.
    const show = registry.__lunalConfirm
    if (!show) return resolve(window.confirm(options.title))
    show({ ...options, resolve })
  })

/** Mounted once, near the app's root: shows what `confirm` asks. */
export function ConfirmHost() {
  /** The open question, then the ones waiting. */
  const queue = useRef<Request[]>([])
  const answeredAt = useRef(-Infinity)
  /** When a waiting question took the place of the one just answered. */
  const replacedAt = useRef(-Infinity)
  const [request, setRequest] = useState<Request | null>(null)
  // Keeps the last question on screen while the dialog animates out.
  const [shown, setShown] = useState<Request | null>(null)
  if (request && request !== shown) setShown(request)

  useEffect(() => {
    const open = (next: Request) => {
      const [current] = queue.current
      if (current && !current.wait && !next.wait) {
        // A new question while one is open: the open one counts as cancelled.
        current.resolve(false)
        queue.current[0] = next
      } else {
        // Came in right after an answer, with that dialog still fading out.
        if (!current && next.wait && performance.now() - answeredAt.current < 500) replacedAt.current = performance.now()
        queue.current.push(next)
      }
      setRequest(queue.current[0]!)
    }
    registry.__lunalConfirm = open
    return () => {
      if (registry.__lunalConfirm === open) registry.__lunalConfirm = null
    }
  }, [])

  const answer = (yes: boolean) => {
    // The second half of a double click isn't an answer to the next question, whose buttons are in the same place.
    if (performance.now() - replacedAt.current < 500) return
    answeredAt.current = performance.now()
    queue.current.shift()?.resolve(yes)
    const next = queue.current[0] ?? null
    if (next) replacedAt.current = answeredAt.current
    setRequest(next)
  }

  const danger = shown?.danger ?? true
  return (
    <Dialog
      open={!!request}
      onClose={() => answer(false)}
      width="sm"
      title={shown?.title ?? ''}
      description={shown?.description}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={() => answer(false)}>
            {shown?.cancelLabel ?? 'Cancel'}
          </Button>
          <Button variant={danger ? 'destructive' : 'primary'} size="sm" autoFocus onClick={() => answer(true)}>
            {shown?.confirmLabel ?? 'Confirm'}
          </Button>
        </>
      }
    />
  )
}
