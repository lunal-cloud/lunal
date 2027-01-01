import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { FaGithub } from 'react-icons/fa'
import Choice from '@/components/onboarding/Choice'
import ChipSelect from '@/components/tasks/ChipSelect'
import { IconButton } from '@/components/ui/Button'
import { confirm } from '@/components/ui/ConfirmDialog'
import Menu, { MenuItem, type MenuTriggerProps } from '@/components/ui/Menu'
import Spinner from '@/components/ui/Spinner'
import { cx } from '@/components/ui/cx'
import { IconAdd, IconCheck, IconDelete, IconFolder, IconLayers, IconMore, IconSettings } from '@/icons'
import {
  isEmptyProject,
  startsFrom,
  useCreateEnvironment,
  useDeleteEnvironment,
  useEnvironments,
  type Environment,
} from '@/hooks/useEnvironments'
import { useGithubRepos } from '@/hooks/useGithub'
import { apiErrorMessage } from '@/lib/apiError'
import { toast } from '@/lib/toast'

/**
 * Onboarding's environment step, without having to set one up: pick a repo, or
 * start in an empty project (what Continue does when nothing is picked). Either
 * makes the environment and moves on. Coming back, it lists the ones there are.
 */
export default function StartFrom({
  empty,
  onPicked,
}: {
  /** Starting in an empty project: whether there's one, and making it (which moves on too). */
  empty: { exists: boolean; pending: boolean; onChoose: () => void }
  /** A repo was picked, and its environment is there. */
  onPicked: () => void
}) {
  const list = useEnvironments().data ?? []
  const remove = useDeleteEnvironment()

  const onDelete = async (environment: Environment) => {
    const ok = await confirm({
      title: `Delete ${environment.name}?`,
      description: isEmptyProject(environment) ? 'Tasks already in it keep working.' : 'Tasks already in it keep working from their repos.',
      confirmLabel: 'Delete',
    })
    if (!ok) return
    try {
      await remove.mutateAsync(environment.id)
      toast.success(`${environment.name} deleted`)
    } catch (error) {
      toast.error("Couldn't delete", { description: apiErrorMessage(error) })
    }
  }

  if (!list.length) {
    return (
      <div className="grid grid-cols-2 gap-2 max-sm:grid-cols-1">
        <RepoMenu onPicked={onPicked}>
          {(menu, busy) => (
            <Choice
              menu={menu}
              busy={busy}
              mark={<FaGithub />}
              title="One of your repos"
              line="Agents clone it and work on its code."
              action="Pick a repo"
            />
          )}
        </RepoMenu>
        <Choice
          onClick={empty.onChoose}
          busy={empty.pending}
          mark={<IconFolder />}
          title="An empty project"
          line="Agents build it from scratch."
          action="Start empty"
          note="Default"
        />
      </div>
    )
  }

  const add =
    'flex h-11 w-full items-center gap-2.5 rounded-xl bg-surface px-4 text-left text-[13.5px] font-medium shadow-hairline transition-colors hover:bg-surface-hover [&>svg]:size-4 [&>svg]:text-fg-muted'
  return (
    <div className="flex flex-col gap-3">
      {/* Two and a bit show; the rest scroll, so adding one is always in view. */}
      <div className="max-h-[141px] overflow-y-auto rounded-xl bg-surface shadow-hairline max-sm:max-h-[212px]">
        {list.map((e, i) => (
          <div key={e.id} className={cx('flex items-center gap-3 px-4 py-2.5', i > 0 && 'border-t border-border')}>
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-wash text-fg-muted [&>svg]:size-4">
              {isEmptyProject(e) ? <IconFolder /> : <IconLayers />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] leading-5 font-medium">{e.name}</span>
              {startsFrom(e) !== e.name && (
                <span className="block truncate text-[12.5px] leading-[18px] text-fg-muted">{startsFrom(e)}</span>
              )}
            </span>
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-success-soft text-success">
              <IconCheck className="size-3" />
            </span>
            <Menu
              className="-mr-2 -ml-1.5 shrink-0"
              trigger={(props) => (
                <IconButton {...props} label={`${e.name} options`}>
                  <IconMore />
                </IconButton>
              )}
            >
              <MenuItem icon={<IconDelete />} danger onSelect={() => void onDelete(e)}>
                Delete
              </MenuItem>
            </Menu>
          </div>
        ))}
      </div>
      <div className={cx('grid gap-2', !empty.exists && 'grid-cols-2')}>
        <RepoMenu onPicked={onPicked}>
          {(menu, busy) => (
            <button type="button" {...menu} disabled={busy} className={cx(add, menu['aria-expanded'] && 'bg-surface-hover')}>
              {busy ? <Spinner /> : <IconAdd />}
              Add a repo
            </button>
          )}
        </RepoMenu>
        {!empty.exists && (
          <button type="button" onClick={empty.onChoose} disabled={empty.pending} className={add}>
            {empty.pending ? <Spinner /> : <IconFolder />}
            Empty project
          </button>
        )}
      </div>
    </div>
  )
}

/** Your repos, the last pushed first. Picking one makes its environment, as it is; the form is there for more. */
function RepoMenu({ onPicked, children }: { onPicked: () => void; children: (menu: MenuTriggerProps, busy: boolean) => React.ReactNode }) {
  const navigate = useNavigate()
  const repos = useGithubRepos(true)
  const environments = useEnvironments()
  const create = useCreateEnvironment()
  const [picked, setPicked] = useState('')

  const pick = async (fullName: string) => {
    setPicked(fullName)
    try {
      // One for just this repo is there already: nothing to make.
      const there = environments.data?.some((e) => e.repos.length === 1 && e.repos[0]!.fullName === fullName)
      if (!there) await create.mutateAsync({ repos: [{ fullName, baseBranch: null }] })
      onPicked()
    } catch (error) {
      setPicked('')
      toast.error("Couldn't add that repo", { description: apiErrorMessage(error) })
    }
  }

  return (
    <ChipSelect
      label="Repos"
      value={picked}
      onChange={(fullName) => void pick(fullName)}
      searchable={(repos.data?.length ?? 0) > 6}
      menuWidth="w-80"
      options={(repos.data ?? []).map((r) => ({ value: r.fullName, label: r.fullName, hint: r.canPush ? undefined : 'read-only' }))}
      empty={repos.isLoading ? 'Loading your repos…' : repos.isError ? "Couldn't load your repos." : 'No repos yet.'}
      actions={[
        {
          label: 'Several repos, scripts or variables…',
          icon: <IconSettings />,
          onSelect: () => navigate('/environments/new?from=onboarding'),
        },
      ]}
      trigger={(menu) => children(menu, create.isPending)}
    />
  )
}
