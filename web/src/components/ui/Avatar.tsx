import { cx } from './cx'

/** An account's picture as a rounded square, or the first letter of its name. `className` sets its size and corners. */
export default function Avatar({ src, name, className }: { src: string | null; name: string; className: string }) {
  return src ? (
    <img src={src} alt="" className={cx('shrink-0 object-cover shadow-control', className)} />
  ) : (
    <span className={cx('flex shrink-0 items-center justify-center bg-muted font-medium', className)}>{name[0]?.toUpperCase()}</span>
  )
}
