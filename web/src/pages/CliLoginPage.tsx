import { useState, type FormEvent, type ReactNode } from 'react'
import { LuTerminal as IconTerminal } from 'react-icons/lu'
import { useNavigate, useSearchParams } from 'react-router-dom'
import Button from '@/components/ui/Button'
import { fieldClass } from '@/components/ui/classes'
import Field from '@/components/ui/Field'
import { Loading } from '@/components/ui/Spinner'
import { useAnswerCliLogin, useCliLogin } from '@/hooks/useCli'
import { useGetMe } from '@/hooks/useMe'
import { apiErrorMessage } from '@/lib/apiError'
import { toast } from '@/lib/toast'

/**
 * Lets a terminal in, where `lunal` was just run. Opening the page does nothing by
 * itself: anyone can send someone a link, so they compare the code and say so.
 */
export default function CliLoginPage() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const code = params.get('code')?.trim() ?? ''
  const { data: me } = useGetMe()
  const login = useCliLogin(code)
  const answer = useAnswerCliLogin()
  const [answered, setAnswered] = useState<'allowed' | 'refused' | null>(null)
  const [typed, setTyped] = useState('')

  const reply = (allow: boolean) =>
    answer.mutate(
      { code, allow },
      {
        onSuccess: () => setAnswered(allow ? 'allowed' : 'refused'),
        onError: (error) => toast.error("Couldn't answer your terminal", { description: apiErrorMessage(error) }),
      },
    )

  if (answered)
    return (
      <Card
        title={answered === 'allowed' ? 'Your terminal is signed in' : 'Sign-in turned down'}
        text={
          answered === 'allowed' ? 'Go back to it: Lunal is open there. You can close this page.' : 'That terminal can’t use your account.'
        }
      >
        <Button onClick={() => navigate('/')}>Open Lunal here</Button>
      </Card>
    )

  if (!code || login.isError) {
    const enter = (event: FormEvent) => {
      event.preventDefault()
      if (typed.trim()) setParams({ code: typed.trim() }, { replace: true })
      setTyped('')
    }
    return (
      <Card title="Sign in your terminal" text="Run lunal in your terminal and enter the code it shows.">
        <form onSubmit={enter} className="flex flex-col gap-4">
          <Field label="Code" htmlFor="cli-code" error={login.isError ? apiErrorMessage(login.error) : undefined}>
            <input
              id="cli-code"
              autoFocus
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="ABCD-EFGH"
              value={typed}
              onChange={(event) => setTyped(event.target.value.toUpperCase().slice(0, 9))}
              className={fieldClass('md', 'font-mono tracking-[0.12em]')}
            />
          </Field>
          <Button type="submit" variant="primary">
            Continue
          </Button>
        </form>
      </Card>
    )
  }

  if (!login.data)
    return (
      <Card title="Sign in your terminal">
        <Loading className="py-6" />
      </Card>
    )

  return (
    <Card title="Sign in your terminal?" text="Only if you just ran lunal yourself, and it shows this same code.">
      <p className="rounded-[10px] bg-wash py-4 text-center font-mono text-[22px] font-medium tracking-[0.12em]">{login.data.code}</p>
      <dl className="flex flex-col gap-2 text-[13px]">
        {[
          ['Computer', login.data.name],
          ['Account', me?.email],
        ].map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-4">
            <dt className="text-fg-subtle">{label}</dt>
            <dd className="truncate font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[12.5px] leading-5 text-fg-subtle">It can do what you can do in Lunal. Sign it out in Settings → Account.</p>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={answer.isPending} onClick={() => reply(false)}>
          Not me
        </Button>
        <Button variant="primary" loading={answer.isPending} onClick={() => reply(true)}>
          Sign in
        </Button>
      </div>
    </Card>
  )
}

function Card({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="flex w-full max-w-[400px] flex-col gap-5 rounded-[14px] bg-surface p-6 shadow-control">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] bg-wash-strong">
            <IconTerminal className="size-5" />
          </span>
          <div className="min-w-0">
            <h1 className="text-[16px] font-semibold tracking-[-0.02em]">{title}</h1>
            {text && <p className="text-[13px] leading-5 text-fg-subtle">{text}</p>}
          </div>
        </div>
        {children}
      </div>
    </div>
  )
}
