import { Image } from 'expo-image'
import { StyleSheet, View } from 'react-native'
import { GitHubIcon } from '@/components/BrandIcons'
import Button from '@/components/Button'
import { Row, Section, Tile } from '@/components/Card'
import Icon from '@/components/Icon'
import IconButton from '@/components/IconButton'
import { Text } from '@/components/Text'
import { type GithubStatus, useGithubStatus } from '@/hooks/useGithub'
import { useGithubConnect } from '@/hooks/useGithubConnect'
import { useGithubMenu } from '@/hooks/useGithubMenu'
import { githubReady } from '@/hooks/useOnboarding'
import { apiErrorMessage } from '@/lib/api'
import { useColors } from '@/lib/theme'

/** What agents work on: your GitHub repos, or an empty project without GitHub. Once connected, the account and its repos instead. */
export default function GithubStep({
  without,
}: {
  /** Starting without GitHub, in an empty project: whether that's what was chosen, and choosing it. */
  without: { chosen: boolean; pending: boolean; onChoose: () => void }
}) {
  const c = useColors()
  const status = useGithubStatus()
  const github = useGithubConnect()
  const data = status.data
  if (!data) {
    if (!status.errorUpdateCount) return <Text style={[styles.line, { color: c.fgMuted }]}>Checking…</Text>
    return (
      <Section>
        <Row
          first
          title="Couldn't check GitHub"
          line={apiErrorMessage(status.error, 'Trying again…')}
          tile={
            <Tile>
              <GitHubIcon color={c.foreground} />
            </Tile>
          }
          right={<Button small variant="secondary" label="Try again" loading={status.isFetching} onPress={() => void status.refetch()} />}
        />
      </Section>
    )
  }
  if (!data.configured) {
    return (
      <Text style={[styles.notice, { color: c.warning, backgroundColor: c.warningSoft }]}>
        GitHub isn't set up on this server. You can carry on: agents just can't clone repos or open pull requests yet.
      </Text>
    )
  }
  if (data.connected && githubReady(data)) return <Connected status={data} github={github} />

  const signedIn = data.connected && !data.needsReconnect
  /** Both buttons' width: the longer one's. */
  const width = data.connected && !signedIn ? 98 : 84
  return (
    <Section>
      <Row
        first
        title={signedIn ? `@${data.account.login}` : 'Your GitHub'}
        line={signedIn ? 'Now pick the repos.' : data.connected ? 'Access expired.' : 'Use your own repos.'}
        lines={1}
        tile={
          <Tile>
            <GitHubIcon color={c.foreground} />
          </Tile>
        }
        right={
          <Button
            small
            minWidth={width}
            variant="secondary"
            label={signedIn ? 'Choose' : data.connected ? 'Reconnect' : 'Connect'}
            loading={github.busy}
            onPress={() => void github.connect()}
          />
        }
      />
      <Row
        title={without.chosen ? 'Starting without GitHub' : 'Without GitHub'}
        line="In an empty project."
        lines={1}
        tile={
          <Tile>
            {without.chosen ? (
              <Icon ios="checkmark" md="check" size={16} color={c.success} />
            ) : (
              <Icon ios="folder" md="folder" size={17} color={c.fgMuted} />
            )}
          </Tile>
        }
        right={
          without.chosen ? undefined : (
            <Button small minWidth={width} variant="secondary" label="Start" loading={without.pending} onPress={without.onChoose} />
          )
        }
      />
    </Section>
  )
}

/** Whose account it is and where its repos are from, with ways to change them and to disconnect. */
function Connected({
  status,
  github,
}: {
  status: Extract<GithubStatus, { connected: true }>
  github: ReturnType<typeof useGithubConnect>
}) {
  const c = useColors()
  const menu = useGithubMenu()
  const { account, installations } = status
  // Just their own account's: its name is right above.
  const onlyOwn = installations.length === 1 && installations[0]!.account.toLowerCase() === account.login.toLowerCase()
  const which = installations.every((installation) => installation.repositorySelection === 'all') ? 'All repos' : 'Picked repos'
  const from = installations.length === 1 ? installations[0]!.account : `${installations.length} accounts`
  return (
    <Section footer="Change or remove access any time on GitHub.">
      <Row
        first
        title={`@${account.login}`}
        line={onlyOwn ? which : `Repos from ${from}`}
        lines={1}
        tile={
          account.avatarUrl ? (
            <Image source={account.avatarUrl} cachePolicy="disk" style={[styles.avatar, { backgroundColor: c.wash }]} />
          ) : (
            <Tile>
              <GitHubIcon color={c.foreground} />
            </Tile>
          )
        }
        right={
          <View style={styles.actions}>
            <Button
              small
              variant="secondary"
              label="Change"
              loading={github.busy}
              // One account: straight to its repo settings on GitHub. More: GitHub's account picker.
              onPress={() => void (installations.length === 1 ? github.manage(installations[0]!.settingsUrl) : github.install())}
            />
            <IconButton label="GitHub options" ios="ellipsis" md="more_horiz" loading={menu.pending} onPress={menu.open} />
          </View>
        }
      />
    </Section>
  )
}

const styles = StyleSheet.create({
  line: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  notice: { fontSize: 14, lineHeight: 20, borderRadius: 10, overflow: 'hidden', padding: 12 },
  avatar: { width: 32, height: 32, borderRadius: 8 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 4, marginRight: -8 },
})
