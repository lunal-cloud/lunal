import { useEffect, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import Button from '@/components/ui/Button'
import { buttonClass } from '@/components/ui/classes'
import { desktop } from '@/lib/desktop'

/**
 * GitHub's answer to a sign-in started in the mobile or desktop app (which mark
 * the `state` with ".app" and ".desktop") goes back to it, code and all, and the
 * app finishes it. Only ever to the apps' own addresses: one named in the link
 * could be anybody's, and would get the code.
 */
const FROM_APP = /^[\w-]+\.[\w-]+\.(app|desktop)$/
const APPS = {
  app: { address: 'lunal://github-callback', where: 'on your phone' },
  desktop: { address: 'lunal-desktop://app/github/callback', where: 'on your computer' },
}

export default function ReturnToApp({ children }: { children: ReactNode }) {
  const [params] = useSearchParams()
  const [here, setHere] = useState(false)
  // Inside the desktop app itself, the answer has arrived.
  const from = here || desktop ? undefined : (FROM_APP.exec(params.get('state') ?? '')?.[1] as keyof typeof APPS | undefined)
  const link = from && `${APPS[from].address}?${params.toString()}`

  useEffect(() => {
    if (link) window.location.replace(link)
  }, [link])

  if (!from) return children
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-background px-6 text-center">
      <div className="flex flex-col gap-1">
        <h1 className="text-[17px] font-semibold text-foreground">Back to the app</h1>
        <p className="text-[13.5px] text-fg-muted">Lunal {APPS[from].where} finishes connecting GitHub.</p>
      </div>
      <a href={link} className={buttonClass({ variant: 'primary' })}>
        Open Lunal
      </a>
      <Button variant="ghost" size="sm" onClick={() => setHere(true)}>
        Finish here instead
      </Button>
    </main>
  )
}
