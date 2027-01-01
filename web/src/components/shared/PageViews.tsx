import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { countPage } from '@/lib/analytics'

/** Long enough that a page which only sends you on to another isn't counted. */
const SETTLED_MS = 1000

/** Counts each page opened, on Lunal's own app. Renders nothing. */
export default function PageViews() {
  const { pathname } = useLocation()
  useEffect(() => {
    const timer = setTimeout(countPage, SETTLED_MS)
    return () => clearTimeout(timer)
  }, [pathname])
  return null
}
