import { useAuth } from '@clerk/react'
import { useEffect } from 'react'
import { Navigate, useSearchParams } from 'react-router-dom'
import { FaDiscord, FaGithub } from 'react-icons/fa'
import { SiGithubsponsors } from 'react-icons/si'
import AuthCard, { type AuthMode } from '@/components/auth/AuthCard'
import RestartSignIn from '@/components/auth/RestartSignIn'
import AppLoader from '@/components/shared/AppLoader'
import BetaTag from '@/components/shared/BetaTag'
import LunalLogo from '@/components/shared/LunalLogo'
import { peekAuthReturnTo, rememberAuthReturnTo, takeAuthReturnTo } from '@/lib/authReturn'
import { INTERRUPTED_PARAM } from '@/lib/interruptedSignIn'
import { isSigningOut } from '@/lib/signOut'

const LINKS = [
  { label: 'Sponsor on GitHub', href: 'https://github.com/sponsors/rinkitadhana', Icon: SiGithubsponsors },
  { label: 'Join the Discord', href: 'https://discord.gg/3jJSy3HWX9', Icon: FaDiscord },
  { label: 'Lunal on GitHub', href: 'https://github.com/lunal-cloud/lunal', Icon: FaGithub },
]

export default function AuthPage() {
  const { isLoaded, isSignedIn } = useAuth()
  const [params, setParams] = useSearchParams()
  const mode: AuthMode = params.get('mode') === 'signup' ? 'signup' : 'signin'

  const interrupted = params.get(INTERRUPTED_PARAM)

  // The website's pricing sends people here to sign in, then expects them back.
  rememberAuthReturnTo(params.get('redirect_url'))
  const returnTo = peekAuthReturnTo()

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !returnTo) return
    takeAuthReturnTo()
    window.location.replace(returnTo)
  }, [isLoaded, isSignedIn, returnTo])

  if (isSigningOut()) return <AppLoader message="Signing out…" />
  if (!isLoaded) return <AppLoader />
  if (isSignedIn) return returnTo ? <AppLoader /> : <Navigate to="/dashboard" replace />
  if (interrupted) return <RestartSignIn provider={interrupted} onGiveUp={() => setParams({}, { replace: true })} />

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 px-4">
      <div data-titlebar aria-hidden className="fixed inset-x-0 top-0 h-12" />
      <nav data-titlebar className="fixed top-4 right-4 flex items-center gap-1">
        {LINKS.map(({ label, href, Icon }) => (
          <a
            key={label}
            href={href}
            target="_blank"
            rel="noreferrer"
            aria-label={label}
            title={label}
            className="flex size-8 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-foreground"
          >
            <Icon className="size-4" />
          </a>
        ))}
      </nav>
      <div className="flex w-full max-w-[380px] flex-col items-start gap-1.5 px-1.5">
        <div className="flex items-end gap-2">
          <LunalLogo size={44} />
          <h1 className="text-[22px] leading-none font-semibold tracking-[-0.02em] text-foreground">Lunal</h1>
          <BetaTag className="mb-px" />
        </div>
        <p className="text-[14px] text-fg-muted">Run your coding agents in the cloud.</p>
      </div>
      <AuthCard mode={mode} onModeChange={(next) => setParams(next === 'signup' ? { mode: 'signup' } : {}, { replace: true })} />
    </main>
  )
}
