import { freeBlobs } from '@/lib/blobQueries'
import { ThemeProvider } from 'next-themes'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import ClerkRoot from '@/components/shared/ClerkRoot'
import ClerkTokenSync from '@/components/shared/ClerkTokenSync'
import { ConfirmHost } from '@/components/ui/ConfirmDialog'
import ToastHost from '@/components/shared/ToastHost'
import { DesktopSync } from '@/components/shared/DesktopSync'
import { desktop } from '@/lib/desktop'
import { isWaking, wakingRetryDelay } from '@/lib/waking'

const clerkPublishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY
// Clerk through the app's own domain (web/worker). Unset: straight to Clerk.
const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL || undefined

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <ThemedApp>{children}</ThemedApp>
      <ToastHost />
    </ThemeProvider>
  )
}

function ThemedApp({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate()
  const [queryClient] = useState(() =>
    freeBlobs(
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 5 * 60 * 1000,
            refetchOnWindowFocus: false,
            // A sandbox Lunal saved while idle is being brought back: keep asking (about 4 minutes) while it is.
            retry: (failures, error) => (isWaking(error) ? failures < 80 : failures < 3),
            retryDelay: wakingRetryDelay,
          },
        },
      }),
    ),
  )

  if (!clerkPublishableKey || clerkPublishableKey === 'pk_test_xxx') {
    return (
      <div className="flex min-h-screen w-full items-center justify-center p-6">
        <div className="w-full max-w-xl rounded-[16px] bg-tray p-1">
          <div className="px-3 pt-1.5 pb-2 text-sm font-medium">Clerk setup required</div>
          <div className="rounded-2xl bg-surface p-4 shadow-card">
            <p className="mb-3 text-[13.5px] leading-5 text-fg-muted">
              Add your Clerk publishable key to <code>web/.env</code> and restart the dev server.
            </p>
            <pre className="overflow-auto rounded-xl bg-tray p-3 font-mono text-[12.5px] shadow-[inset_0_0_0_var(--hairline)_var(--border)]">
              VITE_CLERK_PUBLISHABLE_KEY=pk_test_xxxxx
            </pre>
          </div>
        </div>
      </div>
    )
  }

  return (
    <ClerkRoot
      publishableKey={clerkPublishableKey}
      proxyUrl={clerkProxyUrl}
      routerPush={(to) => navigate(to)}
      routerReplace={(to) => navigate(to, { replace: true })}
      afterSignOutUrl="/auth"
      signInFallbackRedirectUrl="/dashboard"
      signUpFallbackRedirectUrl="/dashboard"
    >
      <QueryClientProvider client={queryClient}>
        <ClerkTokenSync />
        {desktop && <DesktopSync desktop={desktop} />}
        {children}
        <ConfirmHost />
      </QueryClientProvider>
    </ClerkRoot>
  )
}
