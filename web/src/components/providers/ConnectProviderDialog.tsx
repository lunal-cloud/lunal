import { useEffect, useState, type ComponentProps } from 'react'
import { IconArrowUpRight, IconEye, IconEyeOff } from '@/icons'
import PairMachine from '@/components/providers/PairMachine'
import Button from '@/components/ui/Button'
import CopyButton from '@/components/ui/CopyButton'
import Dialog from '@/components/ui/Dialog'
import Field from '@/components/ui/Field'
import Segmented from '@/components/ui/Segmented'
import { fieldClass } from '@/components/ui/classes'
import {
  useConnectProvider,
  useUpdateCredential,
  type ConnectorInfo,
  type Credential,
  type CredentialKind,
  type SubscriptionLogin,
} from '@/hooks/useProviders'
import { apiErrorMessage } from '@/lib/apiError'
import { toast } from '@/lib/toast'

const inputClass = fieldClass()

interface Props {
  /** The sandbox provider or agent being connected. */
  provider: ConnectorInfo | null
  kind: CredentialKind
  /** When set, the dialog replaces this credential's keys instead of adding a new one. */
  credential?: Credential | null
  onClose: () => void
}

export default function ConnectProviderDialog({ provider, kind, credential, onClose }: Props) {
  const [pending, setPending] = useState(false)
  // Keep showing the last provider while the dialog animates out.
  const [shown, setShown] = useState(provider)
  if (provider && provider !== shown) setShown(provider)
  // Where to get a key for what the form has picked; none for a plan sign-in.
  const [keysUrl, setKeysUrl] = useState<string | null>(null)
  const pairs = shown?.connect === 'pairing'
  const title = pairs
    ? credential
      ? `Pair “${credential.label}” again`
      : 'Connect your own machine'
    : shown && (credential ? `Update ${shown.name} key` : `Connect ${shown.name}`)

  return (
    <Dialog
      open={!!provider}
      onClose={onClose}
      locked={pending}
      title={title ?? ''}
      description={pairs ? 'Runs tasks in Docker on a Linux x64 machine you own.' : shown && keysUrl && <KeysLink href={keysUrl} />}
    >
      {shown && (
        <CredentialForm
          key={shown.id + (credential?.id ?? '')}
          provider={shown}
          kind={kind}
          credential={credential}
          onDone={onClose}
          onPendingChange={setPending}
          onKeysUrlChange={setKeysUrl}
        />
      )}
    </Dialog>
  )
}

export function KeysLink({ href }: { href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-0.5 text-[12.5px] font-medium text-fg-muted underline decoration-border-strong underline-offset-[3px] transition-colors hover:text-foreground hover:decoration-current"
    >
      Get your API key <IconArrowUpRight className="size-3.5" />
    </a>
  )
}

/** What connects this provider: its key form or, for the user's own machine, pairing. */
export function CredentialForm(props: ComponentProps<typeof KeyForm>) {
  if (props.provider.connect === 'pairing') return <PairMachine credential={props.credential} onDone={props.onDone} />
  return <KeyForm {...props} />
}

/** The key form on its own, so onboarding can show it inline instead of in a dialog. */
function KeyForm({
  provider,
  kind,
  credential,
  onDone,
  onPendingChange,
  onKeysUrlChange,
  submitLabel,
  className = '',
}: {
  provider: ConnectorInfo
  kind: CredentialKind
  credential?: Credential | null
  onDone?: (credential: Credential) => void
  onPendingChange?: (pending: boolean) => void
  /** Where to get a key for the way and provider picked: the picked option's, else the connector's; null for a plan sign-in. */
  onKeysUrlChange?: (url: string | null) => void
  submitLabel?: string
  className?: string
}) {
  const subscription = provider.subscription
  const [mode, setMode] = useState<'subscription' | 'apiKey'>(subscription ? 'subscription' : 'apiKey')
  const [label, setLabel] = useState(credential?.label ?? '')
  // Selects start on their first option so they're never submitted empty.
  const initialValues = () => Object.fromEntries(provider.fields.filter((f) => f.options?.length).map((f) => [f.key, f.options![0]!.value]))
  const [values, setValues] = useState<Record<string, string>>(initialValues)
  // A field for one provider only (a custom endpoint's base URL) shows while that one is picked.
  const form = (mode === 'subscription' && subscription ? [subscription.field] : provider.fields).filter(
    (field) => !field.showWhen || field.showWhen.values.includes(values[field.showWhen.field] ?? ''),
  )
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [error, setError] = useState<string | null>(null)
  const connect = useConnectProvider()
  const update = useUpdateCredential()
  const pending = connect.isPending || update.isPending

  useEffect(() => onPendingChange?.(pending), [pending, onPendingChange])

  // A picked option (a provider) has its own keys page, or none (a custom endpoint). Other choices (a region) have no say.
  const picked = provider.fields
    .filter((field) => field.options?.some((option) => option.keysUrl))
    .flatMap((field) => field.options?.find((option) => option.value === values[field.key]) ?? [])[0]
  const keysUrl = mode === 'subscription' && subscription ? null : picked ? (picked.keysUrl ?? null) : provider.keysUrl
  useEffect(() => onKeysUrlChange?.(keysUrl), [keysUrl, onKeysUrlChange])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    // Only the fields of the way chosen (a plan sign-in leaves out the provider picker).
    const shown = new Set(form.map((field) => field.key))
    const fields = Object.fromEntries(
      Object.entries(values)
        .filter(([key]) => shown.has(key))
        .map(([key, value]) => [key, value.trim()])
        .filter(([, value]) => value),
    )
    try {
      let saved: Credential
      if (credential) {
        saved = await update.mutateAsync({ id: credential.id, label: label.trim() || undefined, fields })
        toast.success(`${provider.name} key updated`)
      } else {
        saved = await connect.mutateAsync({ kind, provider: provider.id, label: label.trim() || undefined, fields })
        toast.success(`${provider.name} connected`)
      }
      onDone?.(saved)
    } catch (err) {
      setError(apiErrorMessage(err, `Couldn't connect ${provider.name}.`))
    }
  }

  const idPrefix = `credential-${provider.id}`

  return (
    <form onSubmit={submit} className={`flex flex-col gap-4 ${className}`}>
      <Field label="Name" htmlFor={`${idPrefix}-label`} hint="Shown in your list, e.g. “Personal” or “Work”." optional>
        <input
          id={`${idPrefix}-label`}
          className={inputClass}
          value={label}
          maxLength={60}
          placeholder={provider.name}
          onChange={(event) => setLabel(event.target.value)}
        />
      </Field>

      {subscription && (
        <Field label="Connect with">
          <Segmented
            label="Connect with"
            className="self-start"
            value={mode}
            onChange={(next) => {
              setMode(next)
              // Both modes share the key field; don't carry a token across.
              setValues(initialValues())
              setError(null)
            }}
            options={[
              { value: 'subscription', label: subscription.label },
              { value: 'apiKey', label: 'API key' },
            ]}
          />
        </Field>
      )}

      {mode === 'subscription' && subscription && <SubscriptionCommands subscription={subscription} />}

      {form.map((field) => {
        const id = `${idPrefix}-${field.key}`
        if (field.options) {
          return (
            <Field key={field.key} label={field.label} htmlFor={id} hint={field.help} optional={!field.required}>
              <select
                id={id}
                className={inputClass}
                value={values[field.key] ?? ''}
                onChange={(event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
              >
                {field.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
          )
        }
        const isHidden = field.secret && !revealed[field.key]
        if (field.long) {
          return (
            <Field key={field.key} label={field.label} htmlFor={id} hint={field.help} optional={!field.required}>
              <textarea
                id={id}
                rows={4}
                autoComplete="off"
                spellCheck={false}
                required={field.required}
                aria-invalid={!!error || undefined}
                // Hidden like a password: it's a sign-in.
                className={fieldClass(
                  'md',
                  'h-auto resize-none py-2 font-mono text-[12.5px] leading-5 break-all [-webkit-text-security:disc]',
                )}
                placeholder={field.placeholder}
                value={values[field.key] ?? ''}
                onChange={(event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
              />
            </Field>
          )
        }
        return (
          <Field key={field.key} label={field.label} htmlFor={id} hint={field.help} optional={!field.required}>
            <div className="relative">
              <input
                id={id}
                type={isHidden ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                required={field.required}
                aria-invalid={!!error || undefined}
                className={fieldClass('md', `font-mono text-[13px] ${field.secret ? 'pr-11' : ''}`)}
                placeholder={field.placeholder}
                value={values[field.key] ?? ''}
                onChange={(event) => setValues((prev) => ({ ...prev, [field.key]: event.target.value }))}
              />
              {field.secret && (
                <button
                  type="button"
                  onClick={() => setRevealed((prev) => ({ ...prev, [field.key]: !prev[field.key] }))}
                  aria-label={isHidden ? `Show ${field.label}` : `Hide ${field.label}`}
                  className="absolute top-1/2 right-1.5 flex size-7 -translate-y-1/2 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-wash hover:text-foreground"
                >
                  <span key={String(isHidden)} className="flex animate-blur-in">
                    {isHidden ? <IconEye className="size-4" /> : <IconEyeOff className="size-4" />}
                  </span>
                </button>
              )}
            </div>
          </Field>
        )
      })}

      {error && (
        <p role="alert" className="animate-fade-up rounded-[8px] bg-danger-soft px-3 py-2 text-[13px] leading-5 text-danger">
          {error}
        </p>
      )}

      <p className="text-[12.5px] leading-[18px] text-fg-subtle">
        We check the key before saving and store it encrypted.{' '}
        {kind === 'SANDBOX'
          ? `Sandboxes run and bill on your ${provider.name} account.`
          : mode === 'subscription'
            ? `${provider.name} runs inside your sandboxes and uses your plan's limits.`
            : `${provider.name} runs inside your sandboxes and bills to this key.`}
      </p>

      <Button type="submit" variant="primary" loading={pending} className="w-full">
        {pending ? 'Verifying…' : (submitLabel ?? (credential ? 'Save new key' : 'Connect'))}
      </Button>
    </form>
  )
}

const PACKAGE_MANAGERS = {
  npm: (pkg: string) => `npm install -g ${pkg}`,
  pnpm: (pkg: string) => `pnpm add -g ${pkg}`,
  yarn: (pkg: string) => `yarn global add ${pkg}`,
  bun: (pkg: string) => `bun add -g ${pkg}`,
} as const

type PackageManager = keyof typeof PACKAGE_MANAGERS

/** Runs a package's command once, without installing it. */
const RUNNERS: Record<PackageManager, (command: string) => string> = {
  npm: (command) => `npx ${command}`,
  pnpm: (command) => `pnpm dlx ${command}`,
  yarn: (command) => `yarn dlx ${command}`,
  bun: (command) => `bunx ${command}`,
}

/** The commands that print a subscription token, with a package-manager switcher and copy button. */
function SubscriptionCommands({ subscription }: { subscription: SubscriptionLogin }) {
  const [manager, setManager] = useState<PackageManager>('npm')
  const commands = subscription.npmPackage
    ? [PACKAGE_MANAGERS[manager](subscription.npmPackage), subscription.command]
    : [RUNNERS[manager](subscription.command)]

  return (
    <div className="flex flex-col gap-[7px]">
      <p className="px-0.5 text-[13px] leading-5 font-medium">
        Run this in your terminal, sign in, then paste {subscription.field.long ? 'what it prints' : 'the token'} below
      </p>
      <div className="rounded-2xl bg-tray p-1">
        <div className="flex h-8 items-center gap-2 pr-0.5 pl-1">
          <Segmented
            label="Package manager"
            role="tablist"
            size="sm"
            className="bg-transparent! shadow-none!"
            value={manager}
            onChange={setManager}
            options={(Object.keys(PACKAGE_MANAGERS) as PackageManager[]).map((name) => ({ value: name, label: name }))}
          />
          <span className="flex-1" />
          <CopyButton text={() => commands.join('\n')} label="Copy commands" />
        </div>
        <pre className="mt-1 overflow-x-auto rounded-xl bg-surface px-3 py-2.5 font-mono text-[12.5px] leading-6 shadow-card">
          {commands.map((command) => (
            <div key={command}>
              <span className="text-fg-faint select-none">$ </span>
              {command}
            </div>
          ))}
        </pre>
      </div>
    </div>
  )
}
