import { router } from 'expo-router'
import { StyleSheet, View } from 'react-native'
import { GitHubIcon } from '@/components/BrandIcons'
import Button from '@/components/Button'
import { Row, Section, Tile } from '@/components/Card'
import Icon from '@/components/Icon'
import IconButton from '@/components/IconButton'
import { usePicker } from '@/components/Picker'
import { showActions } from '@/components/Sheet'
import {
  EMPTY_PROJECT,
  type Environment,
  isEmptyProject,
  startsFrom,
  useCreateEnvironment,
  useDeleteEnvironment,
  useEnvironments,
} from '@/hooks/useEnvironments'
import { useGithubRepos, useGithubStatus } from '@/hooks/useGithub'
import { useGithubConnect } from '@/hooks/useGithubConnect'
import { githubReady } from '@/hooks/useOnboarding'
import { apiErrorMessage } from '@/lib/api'
import { confirmDestructive, haptics, notify } from '@/lib/feedback'
import { useColors } from '@/lib/theme'

/** Its buttons' width, the same down the card: "Connect" is the longest. */
const WIDTH = 84

/**
 * Onboarding's environment step, without having to set one up: pick a repo, or
 * start in an empty project (what Continue does when nothing is picked). Either
 * makes the environment and moves on. Coming back, it lists the ones there are.
 */
export default function StartFrom({
  empty,
  onPicked,
}: {
  /** Starting in an empty project: whether there's none yet, and making it (which moves on too). */
  empty: { none: boolean; pending: boolean; onChoose: () => void }
  /** A repo was picked, and its environment is there. */
  onPicked: () => void
}) {
  const c = useColors()
  const list = useEnvironments().data ?? []
  const remove = useDeleteEnvironment()
  const repo = useRepoPicker(list, onPicked)

  if (!list.length) {
    return (
      <Section>
        <Row
          first
          title="One of your repos"
          line="Agents work on it."
          lines={1}
          tile={
            <Tile>
              <GitHubIcon color={c.foreground} />
            </Tile>
          }
          right={
            <Button
              small
              minWidth={WIDTH}
              variant="secondary"
              label={repo.ready ? 'Pick' : 'Connect'}
              loading={repo.busy}
              onPress={repo.open}
            />
          }
        />
        <Row
          title="An empty project"
          line="Built from scratch."
          lines={1}
          tile={
            <Tile>
              <Icon ios="folder" md="folder" size={17} color={c.fgMuted} />
            </Tile>
          }
          right={<Button small minWidth={WIDTH} variant="secondary" label="Start" loading={empty.pending} onPress={empty.onChoose} />}
        />
      </Section>
    )
  }

  const destroy = async (environment: Environment) => {
    const line = isEmptyProject(environment) ? 'Tasks already in it keep working.' : 'Tasks already in it keep working from their repos.'
    if (!(await confirmDestructive(`Delete ${environment.name}?`, line, 'Delete'))) return
    remove.mutate(environment.id, {
      onError: (error) => {
        haptics.error()
        notify("Couldn't delete it", apiErrorMessage(error))
      },
    })
  }
  return (
    <Section>
      {list.map((environment, i) => {
        const from = environment.repos.length > 2 ? `${environment.repos.length} repos` : startsFrom(environment)
        return (
          <Row
            key={environment.id}
            first={i === 0}
            title={environment.name}
            line={from === environment.name ? null : from}
            lines={1}
            tile={
              <Tile>
                {isEmptyProject(environment) ? (
                  <Icon ios="folder" md="folder" size={17} color={c.fgMuted} />
                ) : (
                  <Icon ios="square.3.layers.3d" md="layers" size={17} color={c.fgMuted} />
                )}
              </Tile>
            }
            right={
              <View style={styles.actions}>
                <Icon ios="checkmark.circle.fill" md="check_circle" size={18} color={c.success} />
                <IconButton
                  label={`${environment.name} options`}
                  ios="ellipsis"
                  md="more_horiz"
                  onPress={() =>
                    showActions(environment.name, [
                      {
                        label: 'Delete',
                        destructive: true,
                        icon: <Icon ios="trash" md="delete" color={c.danger} />,
                        onPress: () => void destroy(environment),
                      },
                    ])
                  }
                />
              </View>
            }
          />
        )
      })}
      <Row
        title="Another repo"
        tile={
          <Tile>
            <Icon ios="plus" md="add" size={17} color={c.fgMuted} />
          </Tile>
        }
        right={
          <Button
            small
            minWidth={WIDTH}
            variant="secondary"
            label={repo.ready ? 'Pick' : 'Connect'}
            loading={repo.busy}
            onPress={repo.open}
          />
        }
      />
      {empty.none && (
        <Row
          title={EMPTY_PROJECT}
          line="No repo needed."
          lines={1}
          tile={
            <Tile>
              <Icon ios="folder" md="folder" size={17} color={c.fgMuted} />
            </Tile>
          }
          right={<Button small minWidth={WIDTH} variant="secondary" label="Start" loading={empty.pending} onPress={empty.onChoose} />}
        />
      )}
    </Section>
  )
}

/** Your repos, the last pushed first. Picking one makes its environment, as it is; the form is there for more. Connects GitHub first if it isn't. */
function useRepoPicker(environments: Environment[], onPicked: () => void) {
  const c = useColors()
  const ready = githubReady(useGithubStatus().data)
  const github = useGithubConnect()
  const repos = useGithubRepos(ready)
  const create = useCreateEnvironment()

  const pick = async (fullName: string) => {
    try {
      // One for just this repo is there already: nothing to make.
      const there = environments.some((e) => e.repos.length === 1 && e.repos[0]!.fullName === fullName)
      if (!there) await create.mutateAsync({ repos: [{ fullName, baseBranch: null }] })
      haptics.success()
      onPicked()
    } catch (error) {
      haptics.error()
      notify("Couldn't add that repo", apiErrorMessage(error))
    }
  }

  const open = usePicker({
    title: 'Pick a repo',
    pages: [
      {
        key: 'repo',
        label: 'Pick a repo',
        choices: (repos.data ?? []).map((repo) => ({
          id: repo.fullName,
          label: repo.fullName,
          hint: repo.canPush ? undefined : 'read-only',
        })),
        note: repos.isLoading
          ? 'Loading your repos…'
          : repos.isError
            ? "Couldn't load your repos."
            : repos.data?.length
              ? undefined
              : 'No repos yet.',
        onPick: (fullName) => () => void pick(fullName),
        actions: [
          {
            label: 'Several repos, scripts or variables',
            icon: <Icon ios="gearshape" md="settings" size={18} color={c.fgMuted} />,
            onPress: () => router.push({ pathname: '/environment/[id]', params: { id: 'new' } }),
          },
        ],
      },
    ],
  })

  return { ready, busy: create.isPending || github.busy, open: () => (ready ? open() : void github.connect()) }
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', alignItems: 'center', gap: 4, marginRight: -8 },
})
