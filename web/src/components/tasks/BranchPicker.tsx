import { IconAdd, IconBranch } from '@/icons'
import ChipSelect from '@/components/tasks/ChipSelect'
import { apiErrorMessage } from '@/lib/apiError'
import { remoteBranchRefs } from '@/lib/gitStatus'
import { logGitOutput } from '@/lib/gitOutput'
import { quickInput } from '@/lib/quickInput'
import { toast } from '@/lib/toast'
import { useQueryClient } from '@tanstack/react-query'
import { taskGitKey, useGitRun, useTaskGit, type GitOperation, type GitRepoState, type Task } from '@/hooks/useTasks'

/*
 * Under the chat box, on the left: the branch each repo in the sandbox is on,
 * as a quiet chip. Picking another checks it out (a branch only on GitHub
 * comes down as a local one tracking it); "New branch…" makes one from here.
 * It can't change while the agent works.
 */
export default function BranchPicker({ task, locked }: { task: Task; locked: boolean }) {
  const git = useTaskGit(task)
  const repos = git.data?.repos ?? []
  if (!repos.length) return null
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      {repos.map((repo) => (
        <RepoBranch key={repo.fullName} task={task} repo={repo} named={repos.length > 1} locked={locked} />
      ))}
    </div>
  )
}

function RepoBranch({ task, repo, named, locked }: { task: Task; repo: GitRepoState; named: boolean; locked: boolean }) {
  const run = useGitRun(task.id)
  const queryClient = useQueryClient()

  /** Shows the repo on `branch` at once (a new one joins its branches); the refresh after the git call corrects it. */
  const showOn = (branch: string) =>
    queryClient.setQueryData<{ repos: GitRepoState[] }>(
      taskGitKey(task.id),
      (data) =>
        data && {
          repos: data.repos.map((r) =>
            r.fullName === repo.fullName
              ? { ...r, branch, branches: r.branches.includes(branch) ? r.branches : [...r.branches, branch] }
              : r,
          ),
        },
    )
  /** Switches at once; back to where it was if git refuses. */
  const switchTo = async (operation: GitOperation, branch: string, label: string) => {
    const before = queryClient.getQueryData<{ repos: GitRepoState[] }>(taskGitKey(task.id))
    await queryClient.cancelQueries({ queryKey: taskGitKey(task.id) })
    showOn(branch)
    if (!(await exec(operation, label))) queryClient.setQueryData(taskGitKey(task.id), before)
  }

  const exec = async (operation: GitOperation, label: string) => {
    try {
      const result = await run.mutateAsync({ repo: repo.fullName, operation })
      logGitOutput({ repo: repo.fullName, command: label, ok: true, output: result.output })
      return true
    } catch (error) {
      const text = apiErrorMessage(error)
      logGitOutput({ repo: repo.fullName, command: label, ok: false, output: text })
      toast.error(`${label} failed`, { description: text })
      return false
    }
  }

  // Local branches, then the ones only on GitHub (by their plain name: checking one out tracks it).
  const remote = remoteBranchRefs(repo.branches, repo.remoteBranches)
  const options = [
    ...repo.branches.map((name) => ({ value: name, label: name })),
    ...[...remote.keys()].map((name) => ({ value: name, label: name, hint: 'on GitHub' })),
  ]
  const icon = <IconBranch className="size-3.5" />
  const shown = named ? `${repo.fullName.split('/')[1]}: ${repo.branch}` : repo.branch

  if (locked)
    return (
      <span
        className="flex h-7 min-w-0 items-center gap-1.5 px-2 font-mono text-[12.5px] text-fg-subtle"
        title="Can't switch while the agent works"
      >
        {icon}
        <span className="truncate">{shown}</span>
      </span>
    )

  return (
    <ChipSelect
      label={named ? `${repo.fullName} branch` : 'Branch'}
      icon={icon}
      mono
      value={repo.branch}
      options={options.length ? options : [{ value: repo.branch, label: repo.branch }]}
      onChange={(name) =>
        name !== repo.branch && void switchTo({ op: 'checkout', ref: remote.get(name) ?? name }, name, `Checkout ${name}`)
      }
      searchable={options.length > 8}
      menuWidth="w-72"
      actions={[
        {
          label: 'New branch…',
          icon: <IconAdd />,
          onSelect: async () => {
            const name = await quickInput({ placeholder: `New branch name, from ${repo.branch}`, free: true })
            if (name) await switchTo({ op: 'createBranch', name }, name, `Create Branch ${name}`)
          },
        },
      ]}
    />
  )
}
