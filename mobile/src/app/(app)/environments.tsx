import { router } from 'expo-router'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import Button from '@/components/Button'
import { Row, Section, Tile } from '@/components/Card'
import EmptyState from '@/components/EmptyState'
import Icon from '@/components/Icon'
import LoadFailed from '@/components/LoadFailed'
import { SkeletonRows } from '@/components/Motion'
import Page from '@/components/Page'
import { TextInput } from '@/components/Text'
import { type Environment, startsFrom, useEnvironments } from '@/hooks/useEnvironments'
import { useRefresh } from '@/hooks/useRefresh'
import { noFocusRing, useColors } from '@/lib/theme'

/** What it has beyond its repos: "Scripts · 12 variables". */
const extras = (environment: Environment) => {
  const scripts =
    [environment.setupScript, environment.updateScript, environment.startScript].some((script) => script?.trim()) ||
    Object.values(environment.repoScripts ?? {}).some((own) => own.setup.trim() || own.update.trim() || own.start?.trim())
  const variables =
    environment.envVarNames.length + Object.values(environment.repoEnvVarNames ?? {}).reduce((sum, names) => sum + names.length, 0)
  return [scripts && 'Scripts', variables > 0 && `${variables} variable${variables === 1 ? '' : 's'}`].filter(Boolean).join(' · ')
}

const create = () => router.push({ pathname: '/environment/[id]', params: { id: 'new' } })

/** Environments: the repos, scripts and variables tasks start with. */
export default function Environments() {
  const c = useColors()
  const environments = useEnvironments()
  const refresh = useRefresh(environments.refetch)
  const [query, setQuery] = useState('')

  if (!environments.data) {
    if (environments.isError)
      return (
        <LoadFailed
          title="Couldn't load environments"
          error={environments.error}
          retrying={environments.isFetching}
          onRetry={() => void environments.refetch()}
        />
      )
    return (
      <Page>
        <SkeletonRows rows={3} />
      </Page>
    )
  }
  if (!environments.data.length) {
    return (
      <EmptyState
        ios="square.3.layers.3d"
        md="layers"
        title="No environments yet"
        line="Pick the repos, or none for an empty project, and add scripts and variables if they need them. Tasks start from it."
      >
        <View style={styles.create}>
          <Button label="New environment" onPress={create} />
        </View>
      </EmptyState>
    )
  }
  const q = query.trim().toLowerCase()
  const matches = environments.data.filter((environment) =>
    [environment.name, ...environment.repos.map((repo) => repo.fullName)].some((text) => text.toLowerCase().includes(q)),
  )
  return (
    <Page refreshControl={refresh} style={{ gap: 14 }}>
      {environments.data.length > 6 && (
        <View style={[styles.search, { backgroundColor: c.wash, borderColor: c.border }]}>
          <Icon ios="magnifyingglass" md="search" size={17} color={c.fgSubtle} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search environments"
            placeholderTextColor={c.fgFaint}
            autoCapitalize="none"
            autoCorrect={false}
            clearButtonMode="while-editing"
            accessibilityLabel="Search environments"
            style={[styles.input, { color: c.foreground }]}
          />
        </View>
      )}
      <Section>
        {matches.map((environment, i) => {
          const from = startsFrom(environment)
          return (
            <Row
              key={environment.id}
              first={i === 0}
              title={environment.name}
              line={[from !== environment.name && from, extras(environment)].filter(Boolean).join(' · ') || null}
              tile={
                <Tile>
                  <Icon ios="square.3.layers.3d" md="layers" size={18} color={c.fgMuted} />
                </Tile>
              }
              onPress={() => router.push({ pathname: '/environment/[id]', params: { id: environment.id } })}
            />
          )
        })}
        {!matches.length && <Row first title="No environments match" />}
      </Section>
      <Button
        variant="secondary"
        label="New environment"
        icon={<Icon ios="plus" md="add" size={16} color={c.foreground} />}
        onPress={create}
      />
    </Page>
  )
}

const styles = StyleSheet.create({
  create: { marginTop: 12, minWidth: 180 },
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
})
