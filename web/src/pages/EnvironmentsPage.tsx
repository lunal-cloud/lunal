import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FaGithub } from 'react-icons/fa'
import { IconAdd, IconBranch, IconChevronRight, IconFolder, IconLayers } from '@/icons'
import { EmptyState, PageHeader } from '@/components/ui/Card'
import { cardClass } from '@/components/settings/SettingsFrame'
import { buttonClass } from '@/components/ui/classes'
import SearchField, { NoMatches } from '@/components/ui/SearchField'
import { cx } from '@/components/ui/cx'
import { isEmptyProject, startsFrom, useEnvironments, type Environment } from '@/hooks/useEnvironments'
import { useEnvironmentsBase } from '@/hooks/useEnvironmentsBase'

/** What it has beyond its repos, in a few words: "Scripts · 12 variables". */
const extras = (environment: Environment) => {
  const scripts =
    !!environment.setupScript.trim() ||
    !!environment.updateScript.trim() ||
    !!environment.startScript?.trim() ||
    Object.values(environment.repoScripts ?? {}).some((s) => s.setup.trim() || s.update.trim() || s.start?.trim())
  const variables =
    environment.envVarNames.length + Object.values(environment.repoEnvVarNames ?? {}).reduce((n, names) => n + names.length, 0)
  return [scripts && 'Scripts', variables > 0 && `${variables} variable${variables === 1 ? '' : 's'}`].filter(Boolean).join(' · ')
}

export default function EnvironmentsPage() {
  const environments = useEnvironments()
  const base = useEnvironmentsBase()
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const matches = (environments.data ?? []).filter((environment) =>
    [environment.name, ...environment.repos.flatMap((repo) => [repo.fullName, repo.baseBranch ?? ''])].some((text) =>
      text.toLowerCase().includes(q),
    ),
  )

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-4 pb-10 md:py-14">
      <PageHeader
        title="Environments"
        description="Repos, scripts and variables your tasks start with."
        action={
          <Link to={`${base}/new`} className={buttonClass({ variant: 'primary', size: 'sm' })}>
            <IconAdd /> New environment
          </Link>
        }
      />

      <div className="mt-8">
        {environments.isLoading ? (
          // Rows shaped like the real ones while the list loads.
          <div className={cx(cardClass, 'divide-y divide-border')} aria-busy aria-label="Loading environments">
            {[45, 60, 35].map((width) => (
              <div key={width} className="flex items-center gap-3 px-4 py-3">
                <span className="size-8 shrink-0 animate-pulse rounded-lg bg-wash-strong" />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <span className="h-3 w-28 animate-pulse rounded bg-wash-strong" />
                  <span className="h-2.5 animate-pulse rounded bg-wash" style={{ width: `${width}%` }} />
                </div>
                <span className="h-2.5 w-20 animate-pulse rounded bg-wash" />
              </div>
            ))}
          </div>
        ) : !environments.data?.length ? (
          <div className={cardClass}>
            <EmptyState
              icon={<IconLayers />}
              title="No environments yet"
              description="Pick the repos, and add scripts and variables if they need them. Tasks start from it."
            >
              <Link to={`${base}/new`} className={buttonClass({ variant: 'primary', size: 'sm' })}>
                <IconAdd /> New environment
              </Link>
            </EmptyState>
          </div>
        ) : (
          <>
            <SearchField value={query} onChange={setQuery} label="Search environments" count={matches.length} />
            {matches.length === 0 ? (
              <NoMatches>No environments match.</NoMatches>
            ) : (
              <div className={cx(cardClass, 'divide-y divide-border')}>
                {matches.map((environment) => {
                  const more = extras(environment)
                  return (
                    <Link
                      key={environment.id}
                      to={`${base}/${environment.id}`}
                      className="group flex items-center gap-3 px-4 py-3 transition-colors first:rounded-t-[inherit] last:rounded-b-[inherit] hover:bg-wash"
                    >
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-wash text-fg-muted [&>svg]:size-4">
                        <IconLayers />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{environment.name}</p>
                        <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12.5px] text-fg-muted [&>svg]:size-3 [&>svg]:shrink-0">
                          {isEmptyProject(environment) ? <IconFolder /> : <FaGithub />}
                          <span className="truncate">{startsFrom(environment)}</span>
                          {/* The branch shows for a single repo; with several, they're on the environment's page. */}
                          {environment.repos.length === 1 && environment.repos[0]!.baseBranch && (
                            <>
                              <IconBranch />
                              <span className="truncate font-mono text-[12px]">{environment.repos[0]!.baseBranch}</span>
                            </>
                          )}
                        </p>
                      </div>
                      {more && <span className="shrink-0 text-[12.5px] text-fg-subtle max-sm:hidden">{more}</span>}
                      <IconChevronRight className="size-4 shrink-0 text-fg-faint transition-transform group-hover:translate-x-0.5" />
                    </Link>
                  )
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
