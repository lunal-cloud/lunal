import { useSession } from '@clerk/react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import Button from '@/components/ui/Button'
import { fieldClass } from '@/components/ui/classes'
import Dialog from '@/components/ui/Dialog'
import Field from '@/components/ui/Field'
import { Loading } from '@/components/ui/Spinner'
import type { IdentityCheck } from '@/hooks/useAccount'
import { accountErrorMessage } from '@/lib/clerkError'

type Session = NonNullable<ReturnType<typeof useSession>['session']>
type Verification = Awaited<ReturnType<Session['startVerification']>>

/** What they're asked for now. */
type Step =
  | { kind: 'password'; canEmail: boolean }
  | { kind: 'email_code'; to: string }
  | { kind: 'phone_code'; to: string }
  | { kind: 'totp' }

/**
 * Asks who they are before a change to how they sign in: their password or a
 * code by email, then their second step if they have one. Clerk's own version
 * of this is a script the desktop app doesn't load, and looks like Clerk.
 */
export default function IdentityDialog({ check }: { check: IdentityCheck | null }) {
  return (
    <Dialog open={!!check} onClose={() => check?.cancel()} width="sm" title="Confirm it’s you" description="Before this change is made.">
      {check && <IdentityForm check={check} />}
    </Dialog>
  )
}

function IdentityForm({ check }: { check: IdentityCheck }) {
  const { session } = useSession()
  const [step, setStep] = useState<Step | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const verification = useRef<Verification | null>(null)

  const emailCode = async () => {
    const factor = verification.current?.supportedFirstFactors?.find((entry) => entry.strategy === 'email_code')
    if (!session || factor?.strategy !== 'email_code')
      throw new Error('This account can’t be confirmed here. Sign out and in again, then retry.')
    await session.prepareFirstFactorVerification({ strategy: 'email_code', emailAddressId: factor.emailAddressId })
    setStep({ kind: 'email_code', to: factor.safeIdentifier })
  }

  const next = async (result: Verification) => {
    verification.current = result
    setValue('')
    if (result.status === 'complete') return check.complete()
    if (result.status === 'needs_first_factor') {
      const has = (strategy: string) => !!result.supportedFirstFactors?.some((entry) => entry.strategy === strategy)
      if (has('password')) return setStep({ kind: 'password', canEmail: has('email_code') })
      return emailCode()
    }
    const second = result.supportedSecondFactors ?? []
    if (second.some((entry) => entry.strategy === 'totp')) return setStep({ kind: 'totp' })
    const phone = second.find((entry) => entry.strategy === 'phone_code')
    if (!session || phone?.strategy !== 'phone_code') throw new Error('This account needs a second step Lunal doesn’t support yet.')
    await session.prepareSecondFactorVerification({ strategy: 'phone_code', phoneNumberId: phone.phoneNumberId })
    setStep({ kind: 'phone_code', to: phone.safeIdentifier })
  }

  const attempt = async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await work()
    } catch (err) {
      setError(accountErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  // Once: starting again would void the code just sent.
  const started = useRef(false)
  useEffect(() => {
    if (!session || started.current) return
    started.current = true
    void attempt(async () => next(await session.startVerification({ level: check.level })))
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!session || !step || busy) return
    void attempt(async () => {
      if (step.kind === 'password') await next(await session.attemptFirstFactorVerification({ strategy: 'password', password: value }))
      else if (step.kind === 'email_code')
        await next(await session.attemptFirstFactorVerification({ strategy: 'email_code', code: value.trim() }))
      else await next(await session.attemptSecondFactorVerification({ strategy: step.kind, code: value.trim() }))
    })
  }

  if (!step) return error ? <p className="text-[13px] leading-5 text-danger">{error}</p> : <Loading className="py-6" />

  const password = step.kind === 'password'
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field
        label={password ? 'Your password' : 'Code'}
        htmlFor="identity"
        hint={step.kind === 'totp' ? 'From your authenticator app.' : 'to' in step ? `We sent it to ${step.to}.` : undefined}
        error={error}
      >
        <input
          key={step.kind}
          id="identity"
          autoFocus
          required
          type={password ? 'password' : 'text'}
          inputMode={password ? undefined : 'numeric'}
          autoComplete={password ? 'current-password' : 'one-time-code'}
          value={value}
          onChange={(event) => setValue(password ? event.target.value : event.target.value.replace(/\D/g, '').slice(0, 6))}
          className={fieldClass()}
        />
      </Field>
      <div className="flex justify-end gap-2">
        {step.kind === 'password' && step.canEmail && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void attempt(emailCode)}>
            Email me a code
          </Button>
        )}
        <Button type="submit" variant="primary" size="sm" loading={busy}>
          Confirm
        </Button>
      </div>
    </form>
  )
}
