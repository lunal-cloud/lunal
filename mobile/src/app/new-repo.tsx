import { router, Stack } from 'expo-router'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { HeaderButton } from '@/components/AppHeader'
import { GitHubIcon } from '@/components/BrandIcons'
import Button from '@/components/Button'
import Icon from '@/components/Icon'
import Page from '@/components/Page'
import PickField from '@/components/PickField'
import Segmented from '@/components/Segmented'
import { Text } from '@/components/Text'
import TextField from '@/components/TextField'
import { REPO_NAME, repoOwners, useCreateRepo, useGithubStatus } from '@/hooks/useGithub'
import { useGithubConnect } from '@/hooks/useGithubConnect'
import { apiErrorMessage } from '@/lib/api'
import { haptics } from '@/lib/feedback'
import { newRepoCreated } from '@/lib/newRepo'
import { useColors } from '@/lib/theme'

/**
 * Makes a repo on GitHub: where it goes, its name, and who sees it. An account
 * that hasn't allowed that yet approves it on GitHub first, and comes back here.
 */
export default function NewRepo() {
  const c = useColors()
  const owners = repoOwners(useGithubStatus().data)
  const github = useGithubConnect()
  const create = useCreateRepo()
  const [picked, setPicked] = useState(owners[0]?.account ?? '')
  const [name, setName] = useState('')
  const [visibility, setVisibility] = useState<'private' | 'public'>('private')
  const owner = owners.find((o) => o.account === picked) ?? owners[0]
  const approve = owner?.repoCreation === 'needs_approval'
  const valid = REPO_NAME.test(name)

  const submit = () => {
    if (!owner || !valid || create.isPending) return
    create.mutate(
      { owner: owner.account, name, private: visibility === 'private' },
      {
        onSuccess: (repo) => {
          haptics.success()
          newRepoCreated(repo)
          router.back()
        },
        onError: () => haptics.error(),
      },
    )
  }

  return (
    <>
      <Stack.Screen
        options={{
          headerLeft: () => (
            <HeaderButton label="Close" onPress={() => router.back()}>
              <Icon ios="xmark" md="close" size={17} color={c.foreground} />
            </HeaderButton>
          ),
        }}
      />
      <Page style={{ gap: 18 }}>
        <Text style={[styles.line, { color: c.fgMuted }]}>Made on GitHub, with a README to start from.</Text>
        <PickField
          label="Owner"
          icon={<GitHubIcon size={16} color={c.fgMuted} />}
          value={owner?.account ?? ''}
          options={owners.map((o) => ({
            id: o.account,
            label: o.account,
            hint: o.repoCreation === 'needs_approval' ? 'needs approval' : undefined,
          }))}
          onChange={(next) => {
            setPicked(next)
            create.reset()
          }}
          hint={
            approve
              ? `Lunal needs ${owner.account}'s approval to create repositories there. Approve it on GitHub, then come back.`
              : undefined
          }
        />
        {approve ? (
          <Button label="Approve on GitHub" loading={github.busy} onPress={() => void github.manage(owner.settingsUrl)} />
        ) : (
          <>
            <TextField
              label="Name"
              value={name}
              // GitHub has no spaces in names: a dash, as it does itself.
              onChangeText={(text) => {
                setName(text.replace(/\s/g, '-'))
                if (create.isError) create.reset()
              }}
              placeholder="my-project"
              maxLength={100}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              returnKeyType="done"
              onSubmitEditing={submit}
              error={
                name && !valid
                  ? 'Only letters, numbers, dashes, dots and underscores.'
                  : create.isError
                    ? apiErrorMessage(create.error)
                    : null
              }
            />
            <View style={styles.field}>
              <Text style={[styles.label, { color: c.fgMuted }]}>Who can see it</Text>
              <Segmented
                label="Who can see it"
                value={visibility}
                options={[
                  { value: 'private', label: 'Private' },
                  { value: 'public', label: 'Public' },
                ]}
                onChange={setVisibility}
              />
            </View>
            <Button label="Create repository" loading={create.isPending} disabled={!owner || !valid} onPress={submit} />
          </>
        )}
      </Page>
    </>
  )
}

const styles = StyleSheet.create({
  line: { fontSize: 14, lineHeight: 20 },
  field: { gap: 6 },
  label: { fontSize: 13, fontWeight: '500' },
})
