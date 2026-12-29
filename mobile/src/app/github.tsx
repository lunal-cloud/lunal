import { Image } from 'expo-image'
import { useMemo, useState } from 'react'
import { ActivityIndicator, FlatList, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { GitHubIcon } from '@/components/BrandIcons'
import Button from '@/components/Button'
import { Row, Section } from '@/components/Card'
import EmptyState from '@/components/EmptyState'
import Icon from '@/components/Icon'
import IconButton from '@/components/IconButton'
import LoadFailed from '@/components/LoadFailed'
import Loader from '@/components/Loader'
import { Text, TextInput } from '@/components/Text'
import { type GithubRepo, type GithubStatus, useGithubRepos, useGithubStatus, useRefreshGithub } from '@/hooks/useGithub'
import { useGithubConnect } from '@/hooks/useGithubConnect'
import { useGithubMenu } from '@/hooks/useGithubMenu'
import { useRefresh } from '@/hooks/useRefresh'
import { apiErrorMessage } from '@/lib/api'
import { noFocusRing, useColors } from '@/lib/theme'
import { shortAge } from '@/lib/time'

/** GitHub: your account, where the app is installed, and the repositories it reaches. */
export default function Github() {
  const c = useColors()
  const insets = useSafeAreaInsets()
  const status = useGithubStatus()
  const reload = useRefreshGithub()
  const refresh = useRefresh(reload)
  const data = status.data
  const connected = data?.configured && data.connected ? data : null
  const repos = useGithubRepos(!!connected?.installations.length)
  const [query, setQuery] = useState('')
  const avatars = useMemo(
    () => new Map(connected?.installations.map((i) => [i.account.toLowerCase(), i.avatarUrl])),
    [connected?.installations],
  )
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (repos.data ?? []).filter((repo) => !q || repo.fullName.toLowerCase().includes(q))
  }, [repos.data, query])

  if (!data) {
    if (status.isError)
      return (
        <LoadFailed title="Couldn't load GitHub" error={status.error} retrying={status.isFetching} onRetry={() => void status.refetch()} />
      )
    return <Loader />
  }
  if (!data.configured)
    return (
      <EmptyState
        ios="exclamationmark.circle"
        md="error"
        title="GitHub isn't set up"
        line="This server has no GitHub App yet, so there's nothing to connect."
      />
    )

  return (
    <FlatList
      data={connected?.installations.length ? matches : []}
      keyExtractor={(repo) => repo.fullName}
      renderItem={({ item, index }) => (
        <RepoRow
          repo={item}
          avatar={avatars.get(item.fullName.split('/')[0]!.toLowerCase())}
          first={index === 0}
          last={index === matches.length - 1}
        />
      )}
      initialNumToRender={12}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshControl={refresh}
      contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 24 }]}
      ListHeaderComponent={
        <View style={styles.head}>
          <Account status={data} />
          {!!connected?.installations.length && (
            <View style={styles.repos}>
              <Text style={[styles.title, { color: c.fgMuted }]}>Repositories{repos.data ? ` · ${matches.length}` : ''}</Text>
              <View style={[styles.search, { backgroundColor: c.wash, borderColor: c.border }]}>
                <Icon ios="magnifyingglass" md="search" size={17} color={c.fgSubtle} />
                <TextInput
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Search repositories"
                  placeholderTextColor={c.fgFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  clearButtonMode="while-editing"
                  accessibilityLabel="Search repositories"
                  style={[styles.input, { color: c.foreground }]}
                />
              </View>
            </View>
          )}
        </View>
      }
      ListEmptyComponent={
        !connected?.installations.length ? undefined : repos.isLoading ? (
          <ActivityIndicator style={styles.wait} color={c.fgSubtle} />
        ) : (
          <Text style={[styles.none, { color: c.fgSubtle }]}>
            {repos.isError ? apiErrorMessage(repos.error) : query ? 'No repositories match.' : 'No repositories yet.'}
          </Text>
        )
      }
    />
  )
}

/** The account and where the app is installed. */
function Account({ status }: { status: Extract<GithubStatus, { configured: true }> }) {
  const c = useColors()
  const github = useGithubConnect()
  const menu = useGithubMenu()

  if (!status.connected) {
    return (
      <Section>
        <View style={styles.intro}>
          <GitHubIcon size={30} color={c.foreground} />
          <Text style={[styles.introTitle, { color: c.foreground }]}>Connect GitHub</Text>
          <Text style={[styles.introLine, { color: c.fgMuted }]}>
            Agents clone your repos and open pull requests as you. You choose which repos.
          </Text>
          <View style={styles.introButton}>
            <Button label="Connect GitHub" loading={github.busy} onPress={() => void github.connect()} />
          </View>
        </View>
      </Section>
    )
  }

  return (
    <>
      <Section title="Your account">
        <Row
          first
          title={`@${status.account.login}`}
          line={status.needsReconnect ? 'Access expired: reconnect to keep pushing.' : 'Clones, pushes and opens pull requests as you.'}
          tile={<Avatar uri={status.account.avatarUrl} />}
          right={
            status.needsReconnect ? (
              <Button small label="Reconnect" loading={github.busy} onPress={() => void github.connect()} />
            ) : (
              <IconButton label="GitHub options" ios="ellipsis" md="more_horiz" loading={menu.pending} onPress={menu.open} />
            )
          }
        />
      </Section>
      <Section title="Installed on" note="Accounts and organizations the Lunal app reaches.">
        {status.installations.map((installation, i) => (
          <Row
            key={installation.id}
            first={i === 0}
            title={installation.account}
            line={`${installation.type === 'Organization' ? 'Organization' : 'User'} · ${installation.repositorySelection === 'all' ? 'all repositories' : 'selected repositories'}`}
            tile={<Avatar uri={installation.avatarUrl} />}
            onPress={() => void github.manage(installation.settingsUrl)}
          />
        ))}
        <Row
          first={!status.installations.length}
          title="Add an account or organization"
          line={status.installations.length ? undefined : 'Install the app to give it repositories.'}
          tile={
            <View style={[styles.avatar, styles.center, { backgroundColor: c.wash }]}>
              <Icon ios="plus" md="add" size={17} color={c.fgMuted} />
            </View>
          }
          chevron={!github.busy}
          right={github.busy ? <ActivityIndicator size="small" color={c.fgSubtle} /> : undefined}
          onPress={() => void github.install()}
        />
      </Section>
    </>
  )
}

function Avatar({ uri }: { uri: string | null | undefined }) {
  const c = useColors()
  return uri ? (
    <Image source={uri} cachePolicy="disk" recyclingKey={uri} style={[styles.avatar, { backgroundColor: c.wash }]} />
  ) : (
    <View style={[styles.avatar, styles.center, { backgroundColor: c.wash }]}>
      <GitHubIcon size={17} color={c.foreground} />
    </View>
  )
}

/** One card down the whole list: only its first and last rows are rounded. */
function RepoRow({ repo, avatar, first, last }: { repo: GithubRepo; avatar: string | null | undefined; first: boolean; last: boolean }) {
  const c = useColors()
  const age = repo.pushedAt ? shortAge(repo.pushedAt) : null
  return (
    <View
      style={[
        {
          backgroundColor: c.surface,
          borderColor: c.border,
          borderLeftWidth: StyleSheet.hairlineWidth,
          borderRightWidth: StyleSheet.hairlineWidth,
          borderTopWidth: StyleSheet.hairlineWidth,
        },
        first && styles.first,
        last && [styles.last, { borderBottomWidth: StyleSheet.hairlineWidth }],
      ]}
    >
      <Row
        first
        title={repo.fullName}
        line={[repo.private ? 'Private' : 'Public', repo.defaultBranch, age && (age === 'now' ? 'pushed just now' : `pushed ${age} ago`)]
          .filter(Boolean)
          .join(' · ')}
        tile={<Avatar uri={avatar} />}
        value={repo.canPush ? undefined : 'Read only'}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16 },
  head: { gap: 24 },
  repos: { gap: 8, paddingBottom: 12 },
  title: { fontSize: 13, fontWeight: '500', paddingHorizontal: 4 },
  search: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
  },
  input: { flex: 1, height: 44, fontSize: 16, ...noFocusRing },
  wait: { paddingVertical: 32 },
  none: { fontSize: 14, textAlign: 'center', paddingVertical: 28 },
  intro: { alignItems: 'center', gap: 6, paddingHorizontal: 24, paddingVertical: 28 },
  introTitle: { fontSize: 17, fontWeight: '600', marginTop: 10 },
  introLine: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  introButton: { alignSelf: 'stretch', marginTop: 14 },
  avatar: { width: 34, height: 34, borderRadius: 8 },
  center: { alignItems: 'center', justifyContent: 'center' },
  first: { borderTopLeftRadius: 12, borderTopRightRadius: 12 },
  last: { borderBottomLeftRadius: 12, borderBottomRightRadius: 12 },
})
