import { isReverificationCancelledError } from '@clerk/react/errors'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation } from 'react-router-dom'
import { cardClass, rowsClass, SettingRow, SettingsSection } from '@/components/settings/SettingsFrame'
import Badge from '@/components/ui/Badge'
import Button, { IconButton } from '@/components/ui/Button'
import { fieldClass } from '@/components/ui/classes'
import { cx } from '@/components/ui/cx'
import Field from '@/components/ui/Field'
import PhoneText from '@/components/ui/PhoneText'
import Skeleton from '@/components/ui/Skeleton'
import { useSchoolEmail, useStudent, useSubmitDocument, type Student } from '@/hooks/useStudent'
import { IconClose, IconFileText, IconImage, IconUpload } from '@/icons'
import { accountErrorMessage as messageOf } from '@/lib/clerkError'
import { formatBytes } from '@/lib/formatBytes'
import { toast } from '@/lib/toast'

/** "Dec 24, 2026". */
export const shortDate = (date: string) => new Date(date).toLocaleDateString(undefined, { dateStyle: 'medium' })

const MAX_BYTES = 10 * 1024 * 1024
const FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf']

const started = () => toast.success('You have Self-host free for a year', { description: 'Start your first task.' })

const TITLE = 'Student?'
const DESCRIPTION = (
  <PhoneText phone="Free for a year, renewed while you study.">
    Get Self-host free for a year, and renew it while you’re still studying.
  </PhoneText>
)

/**
 * Settings → Plan: the Self-host plan free for students, by school email or by a document we check.
 * `skeleton` holds its place while it loads, where it's expected to show.
 */
export default function StudentPlan({ skeleton = false }: { skeleton?: boolean }) {
  const student = useStudent()
  const data = student.data
  const [byDocument, setByDocument] = useState(false)
  const shown = data?.canApply === true
  // Arriving from the plan dialog's "Get it free for a year" scrolls here.
  const { hash } = useLocation()
  useEffect(() => {
    if (shown && hash === '#student') window.document.getElementById('student')?.scrollIntoView({ block: 'center' })
  }, [shown, hash])
  if (skeleton && student.isLoading) return <StudentSkeleton />
  // Bought it, or most of a free year is left: nothing to ask for.
  if (!data?.canApply) return null
  const pending = data.latest?.status === 'PENDING'
  const document = byDocument || !data.emailAllowed

  return (
    <SettingsSection
      id="student"
      title={data.until ? 'Renew your student year' : TITLE}
      description={data.emailAllowed ? DESCRIPTION : 'Send a current student ID or enrollment letter for another free year.'}
    >
      {pending ? (
        <div className={rowsClass}>
          <SettingRow
            title={data.latest!.school}
            description={`Sent ${shortDate(data.latest!.createdAt)}. We check these by hand, and your answer shows up here.`}
          >
            <Badge tone="warning">Being checked</Badge>
          </SettingRow>
        </div>
      ) : (
        <div className={cx(cardClass, 'divide-y divide-border')}>
          <div className="p-4">
            <Refusal latest={data.latest} />
            {document ? <DocumentForm uploadsEnabled={data.uploadsEnabled} /> : <EmailForm />}
          </div>
          {data.emailAllowed && data.uploadsEnabled && (
            <p className="px-4 py-3 text-[13px] leading-5 text-fg-muted">
              {document ? 'Have a school email? ' : 'No school email? '}
              <button
                type="button"
                onClick={() => setByDocument(!document)}
                className="font-medium text-foreground underline-offset-2 hover:underline"
              >
                {document ? 'Use it instead' : 'Upload your student ID'}
              </button>
            </p>
          )}
        </div>
      )}
    </SettingsSection>
  )
}

/** The email form's shape, as tall as the real one, so nothing moves when it lands. */
function StudentSkeleton() {
  return (
    <SettingsSection id="student" title={TITLE} description={DESCRIPTION}>
      <div aria-busy className={cx(cardClass, 'divide-y divide-border')}>
        <div className="p-4">
          <Skeleton widths={[100]} className="h-5 w-20 justify-center px-0.5" />
          <div className="mt-[7px] flex items-center gap-2">
            <div className="flex h-9 min-w-0 flex-1 items-center rounded-lg px-3 shadow-[inset_0_0_0_var(--hairline)_var(--border)]">
              <Skeleton widths={[100]} className="w-36" />
            </div>
            <Skeleton widths={[100]} className="w-24" lineClassName="h-9 rounded-[9px]!" />
          </div>
          <Skeleton widths={[100]} className="mt-[7px] h-[17px] w-44 justify-center px-0.5" />
        </div>
        <div className="px-4 py-3">
          <Skeleton widths={[100]} className="h-5 w-60 justify-center" />
        </div>
      </div>
    </SettingsSection>
  )
}

function Refusal({ latest }: { latest: Student['latest'] }) {
  if (latest?.status !== 'REJECTED' && latest?.status !== 'REVOKED') return null
  return (
    <p className="mb-4 text-[13px] leading-5 text-danger">
      {latest.status === 'REJECTED' ? 'We couldn’t accept your last document' : 'Your student plan was taken back'}
      {latest.reason ? `: ${latest.reason}` : '.'}
    </p>
  )
}

/** The input with its buttons beside it; they go under it on a phone. */
const controlRow = 'flex flex-wrap items-center gap-2'
const inputClass = fieldClass('md', 'h-9 sm:text-[13.5px]')
/** Buttons as tall as the input: 36px, between `sm` and `md`. */
const buttonSize = '[--fs:13.5px] [--h:36px] [--px:14px]'
const controlInput = cx(inputClass, 'min-w-48 flex-1')

function EmailForm() {
  const { send, verify } = useSchoolEmail()
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const failed = sent ? verify.error : send.error
  const error = failed && !isReverificationCancelledError(failed) ? messageOf(failed) : undefined

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (sent) verify.mutate({ email: email.trim(), code: code.trim() }, { onSuccess: started })
    else send.mutate(email.trim(), { onSuccess: (student) => (student ? started() : setSent(true)) })
  }

  return (
    <form onSubmit={submit}>
      {sent ? (
        <Field label="Code" htmlFor="student-code" hint={`We sent a 6-digit code to ${email.trim()}.`} error={error}>
          <div className={controlRow}>
            <input
              id="student-code"
              key="code"
              autoFocus
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
              className={controlInput}
            />
            <Button type="submit" variant="brand" className={buttonSize} loading={verify.isPending}>
              Verify
            </Button>
            <Button
              variant="ghost"
              className={buttonSize}
              disabled={verify.isPending}
              onClick={() => {
                setSent(false)
                setCode('')
                verify.reset()
              }}
            >
              Change email
            </Button>
          </div>
        </Field>
      ) : (
        <Field label="School email" htmlFor="student-email" hint="It’s added to your Lunal account." error={error}>
          <div className={controlRow}>
            <input
              id="student-email"
              key="email"
              type="email"
              required
              autoComplete="email"
              placeholder="you@university.edu"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={controlInput}
            />
            <Button type="submit" variant="brand" className={buttonSize} loading={send.isPending}>
              Send code
            </Button>
          </div>
        </Field>
      )}
    </form>
  )
}

function DocumentForm({ uploadsEnabled }: { uploadsEnabled: boolean }) {
  const submitDocument = useSubmitDocument()
  const input = useRef<HTMLInputElement>(null)
  const [school, setSchool] = useState('')
  const [file, setFile] = useState<File | null>(null)
  if (!uploadsEnabled) return <p className="text-[13px] leading-5 text-fg-muted">Uploads aren’t set up on this server.</p>
  const problem = !file
    ? undefined
    : !FILE_TYPES.includes(file.type)
      ? 'Use a PNG, JPEG, WebP or PDF.'
      : file.size > MAX_BYTES
        ? 'That file is over 10 MB.'
        : undefined

  const pick = (next: File | null) => {
    setFile(next)
    submitDocument.reset()
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (file && !problem) submitDocument.mutate({ school: school.trim(), file })
      }}
      className="space-y-4"
    >
      <Field label="School" htmlFor="student-school">
        <input
          id="student-school"
          required
          minLength={2}
          maxLength={200}
          placeholder="Your school’s full name"
          value={school}
          onChange={(event) => setSchool(event.target.value)}
          className={inputClass}
        />
      </Field>
      <Field
        label="Student ID or enrollment letter"
        error={problem ?? (submitDocument.error ? messageOf(submitDocument.error) : undefined)}
      >
        {file ? (
          <PickedFile file={file} locked={submitDocument.isPending} onReplace={() => input.current?.click()} onRemove={() => pick(null)} />
        ) : (
          <DropZone onChoose={() => input.current?.click()} onDrop={pick} />
        )}
        <input
          ref={input}
          type="file"
          accept={FILE_TYPES.join(',')}
          className="hidden"
          onChange={(event) => {
            // Closing the file window without a choice keeps the one there.
            if (event.target.files?.[0]) pick(event.target.files[0])
            event.target.value = ''
          }}
        />
      </Field>
      {/* The button on the right, where the email form has its own; under the line on a phone. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <p className="min-w-48 flex-1 px-0.5 text-[12.5px] leading-[17px] text-fg-subtle">
          Your name, the school and a current date must be readable.
        </p>
        <Button
          type="submit"
          variant="brand"
          className={buttonSize}
          disabled={!file || problem !== undefined}
          loading={submitDocument.isPending}
        >
          Send to be checked
        </Button>
      </div>
    </form>
  )
}

/** Where the document goes: a click opens the file window, or it's dropped in. */
function DropZone({ onChoose, onDrop }: { onChoose: () => void; onDrop: (file: File) => void }) {
  const [over, setOver] = useState(false)
  return (
    <button
      type="button"
      onClick={onChoose}
      onDragOver={(event) => {
        event.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault()
        setOver(false)
        const file = event.dataTransfer.files[0]
        if (file) onDrop(file)
      }}
      className={cx(
        'flex w-full flex-col items-center rounded-[10px] border border-dashed px-4 py-5 text-center transition-colors',
        over ? 'border-brand bg-brand/5' : 'border-border-strong hover:bg-wash',
      )}
    >
      <IconUpload className={cx('size-5', over ? 'text-brand' : 'text-fg-muted')} />
      <span className="mt-2 text-[13px] leading-5 text-fg-muted">
        <span className="font-medium text-foreground">Choose a file</span> or drop it here
      </span>
      <span className="text-[12.5px] leading-[17px] text-fg-subtle">PNG, JPEG, WebP or PDF, up to 10 MB</span>
    </button>
  )
}

/** The chosen document, before it's sent. */
function PickedFile({ file, locked, onReplace, onRemove }: { file: File; locked: boolean; onReplace: () => void; onRemove: () => void }) {
  const Icon = file.type.startsWith('image/') ? IconImage : IconFileText
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-[10px] py-2.5 pr-2 pl-2.5 shadow-[inset_0_0_0_var(--hairline)_var(--border)]">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-wash text-fg-muted">
        <Icon className="size-[18px]" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] leading-[18px] font-medium">{file.name}</p>
        <p className="text-[12px] leading-4 text-fg-subtle">{formatBytes(file.size)}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button variant="ghost" size="sm" disabled={locked} onClick={onReplace}>
          Replace
        </Button>
        <IconButton label="Remove file" disabled={locked} onClick={onRemove}>
          <IconClose />
        </IconButton>
      </div>
    </div>
  )
}
