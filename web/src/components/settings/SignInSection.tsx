import { useUser } from '@clerk/react'
import { isReverificationCancelledError } from '@clerk/react/errors'
import { useState, type FormEvent } from 'react'
import IdentityDialog from '@/components/settings/IdentityDialog'
import { rowsClass, SettingRow, SettingsSection } from '@/components/settings/SettingsFrame'
import Button from '@/components/ui/Button'
import { fieldClass } from '@/components/ui/classes'
import Dialog from '@/components/ui/Dialog'
import Field from '@/components/ui/Field'
import { useChangeEmail, useIdentityCheck, useSavePassword, type Verified } from '@/hooks/useAccount'
import type { MeUser } from '@/hooks/useMe'
import { accountErrorMessage } from '@/lib/clerkError'
import { toast } from '@/lib/toast'

/** What to show for a failed change; nothing when they closed the "Confirm it's you" dialog. */
const problem = (error: unknown) => (error && !isReverificationCancelledError(error) ? accountErrorMessage(error) : undefined)

/** How they sign in: the email and the password. */
export default function SignInSection({ me }: { me: MeUser }) {
  const { user } = useUser()
  const { check, verified } = useIdentityCheck()
  const [open, setOpen] = useState<'email' | 'password' | null>(null)
  const close = () => setOpen(null)
  const hasPassword = user?.passwordEnabled ?? true

  return (
    <SettingsSection title="Sign-in">
      <div className={rowsClass}>
        <SettingRow title="Email" description={<span className="[overflow-wrap:anywhere]">{me.email}</span>}>
          <Button size="sm" disabled={!user} onClick={() => setOpen('email')}>
            Change
          </Button>
        </SettingRow>
        <SettingRow
          title="Password"
          description={hasPassword ? 'For signing in with your email.' : 'Not set. You sign in with Google, Apple or GitHub.'}
        >
          <Button size="sm" disabled={!user} onClick={() => setOpen('password')}>
            {hasPassword ? 'Change' : 'Set password'}
          </Button>
        </SettingRow>
      </div>
      <EmailDialog open={open === 'email'} onClose={close} verified={verified} />
      <PasswordDialog open={open === 'password'} onClose={close} verified={verified} hasPassword={hasPassword} />
      <IdentityDialog check={check} />
    </SettingsSection>
  )
}

interface ChangeProps {
  open: boolean
  onClose: () => void
  verified: Verified
}

function EmailDialog({ open, onClose, verified }: ChangeProps) {
  const { send, verify, abandon } = useChangeEmail(verified)
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  /** The new address, waiting for its code. */
  const [id, setId] = useState<string | null>(null)
  const busy = send.isPending || verify.isPending

  const reset = () => {
    setId(null)
    setCode('')
    send.reset()
    verify.reset()
  }
  const finish = () => {
    toast.success('Email changed', { description: email.trim() })
    setEmail('')
    reset()
    onClose()
  }
  /** Gives up on the address the code went to. */
  const back = () => {
    if (id) abandon(id)
    reset()
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (id) verify.mutate({ id, code }, { onSuccess: finish })
    else send.mutate(email.trim(), { onSuccess: (sent) => (sent ? setId(sent) : finish()) })
  }

  return (
    <Dialog
      open={open}
      locked={busy}
      width="sm"
      title="Change email"
      description="Your old email stops signing you in, unless it belongs to your Google, Apple or GitHub sign-in."
      onClose={() => {
        back()
        setEmail('')
        onClose()
      }}
      footer={
        <>
          {id && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={back}>
              Use another email
            </Button>
          )}
          <Button type="submit" form="change-email" variant="primary" size="sm" loading={busy}>
            {id ? 'Verify' : 'Send code'}
          </Button>
        </>
      }
    >
      <form id="change-email" onSubmit={submit}>
        {id ? (
          <Field label="Code" htmlFor="new-email-code" hint={`We sent a 6-digit code to ${email.trim()}.`} error={problem(verify.error)}>
            <input
              key="code"
              id="new-email-code"
              autoFocus
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              className={fieldClass()}
            />
          </Field>
        ) : (
          <Field label="New email" htmlFor="new-email" error={problem(send.error)}>
            <input
              key="email"
              id="new-email"
              type="email"
              autoFocus
              required
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={fieldClass()}
            />
          </Field>
        )}
      </form>
    </Dialog>
  )
}

function PasswordDialog({ open, onClose, verified, hasPassword }: ChangeProps & { hasPassword: boolean }) {
  const save = useSavePassword(verified)
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [differs, setDiffers] = useState(false)
  const close = () => {
    setPassword('')
    setAgain('')
    setDiffers(false)
    save.reset()
    onClose()
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (save.isPending) return
    setDiffers(password !== again)
    if (password !== again) return
    save.mutate(password, {
      onSuccess: () => {
        toast.success(hasPassword ? 'Password changed' : 'Password set')
        close()
      },
    })
  }

  return (
    <Dialog
      open={open}
      locked={save.isPending}
      width="sm"
      title={hasPassword ? 'Change password' : 'Set a password'}
      description="You’ll be signed out on your other devices and terminals."
      onClose={close}
      footer={
        <>
          <Button variant="ghost" size="sm" disabled={save.isPending} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="change-password" variant="primary" size="sm" loading={save.isPending}>
            {hasPassword ? 'Change password' : 'Set password'}
          </Button>
        </>
      }
    >
      <form id="change-password" onSubmit={submit} className="flex flex-col gap-4">
        <Field label="New password" htmlFor="new-password" error={problem(save.error)}>
          <input
            id="new-password"
            type="password"
            autoFocus
            required
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className={fieldClass()}
          />
        </Field>
        <Field label="New password again" htmlFor="new-password-again" error={differs ? 'These two don’t match.' : undefined}>
          <input
            id="new-password-again"
            type="password"
            required
            autoComplete="new-password"
            value={again}
            onChange={(event) => {
              setAgain(event.target.value)
              setDiffers(false)
            }}
            className={fieldClass()}
          />
        </Field>
      </form>
    </Dialog>
  )
}
