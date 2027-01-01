import { desktop } from '@/lib/desktop'

/**
 * For animations behind the page. In the desktop app they stop while another app
 * is in front, so the system can free the graphics memory they hold; a browser tab
 * keeps them. Tells `onChange` when that changes, and says how it is now.
 */
export const watchWindowFocus = (onChange: (focused: boolean) => void) => {
  if (!desktop) return { focused: true, stop: () => {} }
  const focus = () => onChange(true)
  const blur = () => onChange(false)
  window.addEventListener('focus', focus)
  window.addEventListener('blur', blur)
  return {
    focused: document.hasFocus(),
    stop: () => {
      window.removeEventListener('focus', focus)
      window.removeEventListener('blur', blur)
    },
  }
}
