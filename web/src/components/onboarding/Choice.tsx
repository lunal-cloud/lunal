import Spinner from '@/components/ui/Spinner'
import { buttonClass } from '@/components/ui/classes'
import { cx } from '@/components/ui/cx'
import type { MenuTriggerProps } from '@/components/ui/Menu'
import { IconCheck, IconChevronDown } from '@/icons'

/**
 * One of two ways to go on, side by side (your repos, or an empty project).
 * All of it is the button; the one drawn in it says what it does. On a phone
 * the tiles stack, each with its mark beside its text.
 */
export default function Choice({
  href,
  onClick,
  menu,
  mark,
  title,
  line,
  action,
  note,
  chosen = false,
  busy = false,
}: {
  /** Leaves for another page; without it, it's a button. */
  href?: string
  onClick?: () => void
  /** Opens a menu: its trigger's props, and a chevron on the button. */
  menu?: MenuTriggerProps
  mark: React.ReactNode
  title: string
  line: string
  action: string
  /** A word about it, in its corner. */
  note?: string
  /** Picked before: a check in its corner. */
  chosen?: boolean
  busy?: boolean
}) {
  const className = cx(
    'relative flex size-full flex-col rounded-xl bg-surface p-4 text-left shadow-hairline transition-colors duration-150 hover:bg-surface-hover',
    menu?.['aria-expanded'] && 'bg-surface-hover',
  )
  const inside = (
    <>
      <span className="flex flex-1 gap-3 sm:flex-col">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-wash [&>svg]:size-5" aria-hidden>
          {mark}
        </span>
        <span className="min-w-0">
          <span className="block text-[13.5px] leading-5 font-medium">{title}</span>
          <span className="block text-[12.5px] leading-[18px] text-fg-muted">{line}</span>
        </span>
      </span>
      <span className={buttonClass({ size: 'sm', className: 'mt-3.5 w-full' })} aria-busy={busy || undefined}>
        {busy && <Spinner />}
        {action}
        {menu && (
          <IconChevronDown
            className={cx('size-3.5! text-fg-subtle transition-transform duration-200', menu['aria-expanded'] && 'rotate-180')}
          />
        )}
      </span>
      {chosen ? (
        <span className="absolute top-3 right-3 grid size-5 place-items-center rounded-full bg-success-soft text-success" title="Picked">
          <IconCheck className="size-3" />
        </span>
      ) : (
        note && (
          <span className="absolute top-3 right-3 flex h-6 items-center rounded-full bg-wash px-2 text-[12px] font-medium text-fg-muted">
            {note}
          </span>
        )
      )}
    </>
  )
  return href ? (
    <a href={href} onClick={onClick} className={className}>
      {inside}
    </a>
  ) : (
    <button type="button" onClick={onClick} disabled={busy} className={className} {...menu}>
      {inside}
    </button>
  )
}
