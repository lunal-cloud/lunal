import { useEffect, useRef, useState } from 'react'
import { FaGithub } from 'react-icons/fa'
import { IconArrowUpRight } from '@/icons'
import ChipSelect from '@/components/tasks/ChipSelect'
import Button from '@/components/ui/Button'
import { buttonClass, fieldClass } from '@/components/ui/classes'
import Dialog from '@/components/ui/Dialog'
import Field from '@/components/ui/Field'
import Segmented from '@/components/ui/Segmented'
import { REPO_NAME, useCreateRepo, useRefreshGithub, type GithubInstallation, type GithubRepo } from '@/hooks/useGithub'
import { apiErrorMessage } from '@/lib/apiError'
import { toast } from '@/lib/toast'

/**
 * Makes a repo on GitHub without leaving the app: where it goes, its name, and
 * who sees it. An account that hasn't allowed that yet is sent to GitHub to
 * approve it, in a new tab, so the form behind stays as it was.
 */
export default function NewRepoDialog({
  open,
  owners,
  onClose,
  onCreated,
}: {
  open: boolean
  /** Accounts and organizations it can go to (repoOwners). */
  owners: GithubInstallation[]
  onClose: () => void
  onCreated: (repo: GithubRepo) => void
}) {
  const create = useCreateRepo()
  const refresh = useRefreshGithub()
  const [owner, setOwner] = useState('')
  const [name, setName] = useState('')
  const [visibility, setVisibility] = useState<'private' | 'public'>('private')
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const [wasOpen, setWasOpen] = useState(false)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setOwner(owners[0]?.account ?? '')
      setName('')
      setVisibility('private')
      setError(null)
    }
  }
  const at = owners.find((o) => o.account === owner)
  const approve = open && at?.repoCreation === 'needs_approval'
  const valid = REPO_NAME.test(name)

  // Ready to type. Not autoFocus: the dialog takes the focus itself as it opens.
  useEffect(() => {
    if (open && !approve) nameRef.current?.focus()
  }, [open, approve])

  // Back from approving it on GitHub: what's allowed now.
  useEffect(() => {
    if (!approve) return
    const check = () => void refresh().catch(() => {})
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [approve])

  const submit = async () => {
    if (!valid || !at || approve || create.isPending) return
    setError(null)
    try {
      const repo = await create.mutateAsync({ owner, name, private: visibility === 'private' })
      toast.success(`${repo.fullName} created`)
      onCreated(repo)
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't create the repository."))
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      locked={create.isPending}
      width="sm"
      title="New repository"
      description="Made on GitHub, with a README to start from."
      footer={
        <>
          <Button variant="ghost" size="sm" disabled={create.isPending} onClick={onClose}>
            Cancel
          </Button>
          {approve ? (
            <a href={at.settingsUrl} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'primary', size: 'sm' })}>
              Approve on GitHub <IconArrowUpRight />
            </a>
          ) : (
            <Button variant="primary" size="sm" disabled={!valid || !at} loading={create.isPending} onClick={() => void submit()}>
              Create repository
            </Button>
          )}
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <Field
          label="Owner"
          hint={approve ? `Lunal needs ${owner}'s approval to create repositories there. Approve it on GitHub, then come back.` : undefined}
        >
          <ChipSelect
            label="Owner"
            variant="field"
            icon={<FaGithub />}
            value={owner}
            onChange={(next) => {
              setOwner(next)
              setError(null)
            }}
            menuWidth="w-72"
            searchable={owners.length > 6}
            options={owners.map((o) => ({
              value: o.account,
              label: o.account,
              hint: o.repoCreation === 'needs_approval' ? 'needs approval' : undefined,
            }))}
          />
        </Field>
        {!approve && (
          <>
            <Field
              label="Name"
              htmlFor="new-repo-name"
              error={name && !valid ? 'Only letters, numbers, dashes, dots and underscores.' : error}
            >
              <input
                ref={nameRef}
                id="new-repo-name"
                value={name}
                // GitHub has no spaces in names: a dash, as it does itself.
                onChange={(event) => {
                  setName(event.target.value.replace(/\s/g, '-'))
                  setError(null)
                }}
                placeholder="my-project"
                maxLength={100}
                spellCheck={false}
                autoComplete="off"
                className={fieldClass('md')}
              />
            </Field>
            <Field label="Who can see it">
              <Segmented<'private' | 'public'>
                label="Who can see it"
                className="self-start"
                value={visibility}
                onChange={setVisibility}
                options={[
                  { value: 'private', label: 'Private' },
                  { value: 'public', label: 'Public' },
                ]}
              />
            </Field>
          </>
        )}
      </form>
    </Dialog>
  )
}
