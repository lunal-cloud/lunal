import { router } from 'expo-router'
import { useDeferredValue, useEffect, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native'
import { Centered } from '@/components/AboveKeyboard'
import EmptyState from '@/components/EmptyState'
import Icon from '@/components/Icon'
import { Text, TextInput } from '@/components/Text'
import ThreadRow from '@/components/ThreadRow'
import { searchWords, THREADS_MAX, type ThreadSearchResult, useTasks, useThreadSearch } from '@/hooks/useTasks'
import { openChat } from '@/lib/lastChat'
import { noFocusRing, useColors } from '@/lib/theme'

/** Search: threads by their title at once, then by what was said in them, from the server. */
export default function Search() {
  const c = useColors()
  const [query, setQuery] = useState('')
  // Asked for once typing rests, so a word isn't a request a letter.
  const [settled, setSettled] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSettled(query), 220)
    return () => clearTimeout(timer)
  }, [query])
  const words = searchWords(useDeferredValue(query))
  const tasks = useTasks(false, THREADS_MAX)
  const found = useThreadSearch(settled)

  const byTitle = words.length ? (tasks.data ?? []).filter((task) => words.every((word) => task.title.toLowerCase().includes(word))) : []
  const seen = new Set(byTitle.map((task) => task.id))
  // While the words change, the last answer still stands where every word is in what it found.
  const said = words.length && settled.trim() === query.trim() ? (found.data ?? []).filter((result) => !seen.has(result.task.id)) : []
  const results: ThreadSearchResult[] = [...byTitle.map((task) => ({ task, match: null })), ...said]
  const looking = query.trim().length >= 2 && (settled !== query || found.isFetching)

  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      <View style={[styles.field, { backgroundColor: c.wash, borderColor: c.border }]}>
        <Icon ios="magnifyingglass" md="search" size={18} color={c.fgSubtle} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search threads and messages"
          placeholderTextColor={c.fgFaint}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          clearButtonMode="while-editing"
          accessibilityLabel="Search threads and messages"
          style={[styles.input, { color: c.foreground }]}
        />
        {looking && <ActivityIndicator size="small" color={c.fgSubtle} />}
      </View>
      {!words.length ? (
        <Centered>
          <EmptyState ios="magnifyingglass" md="search" title="Search your threads" line="By their title, or by anything said in them." />
        </Centered>
      ) : !results.length ? (
        looking ? null : (
          <Centered>
            <EmptyState
              ios="magnifyingglass"
              md="search"
              title="No results"
              line={found.isError ? found.error.message : `Nothing matches “${query.trim()}”.`}
            />
          </Centered>
        )
      ) : (
        <FlatList
          data={results}
          keyExtractor={(result) => result.task.id}
          renderItem={({ item }) => <Result result={item} words={words} />}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        />
      )}
    </View>
  )
}

/** A thread, and under it the message it was found by. That opens the chat it's in. */
function Result({ result: { task, match }, words }: { result: ThreadSearchResult; words: string[] }) {
  const c = useColors()
  if (!match) return <ThreadRow task={task} active={false} ring={c.background} />
  return (
    <View>
      <ThreadRow task={task} active={false} ring={c.background} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${match.source === 'user' ? 'You' : 'Agent'}: ${match.snippet}`}
        onPress={() => {
          openChat(task.id, match.chatId)
          router.navigate({ pathname: '/tasks/[id]', params: { id: task.id } })
        }}
        style={({ pressed }) => [styles.match, { borderLeftColor: c.borderStrong }, pressed && { backgroundColor: c.wash }]}
      >
        <Text numberOfLines={3} style={[styles.snippet, { color: c.fgSubtle }]}>
          <Text style={{ color: c.fgMuted, fontWeight: '500' }}>{match.source === 'user' ? 'You: ' : 'Agent: '}</Text>
          {marked(match.snippet, words).map((part, i) =>
            part.hit ? (
              <Text key={i} style={{ color: c.foreground, fontWeight: '600' }}>
                {part.text}
              </Text>
            ) : (
              part.text
            ),
          )}
        </Text>
        {match.hits > 1 && <Text style={[styles.more, { color: c.fgFaint }]}>and {match.hits - 1} more</Text>}
      </Pressable>
    </View>
  )
}

/** A snippet cut where the words are. */
const marked = (text: string, words: string[]) => {
  const pattern = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
  return text.split(pattern).map((part, i) => ({ text: part, hit: i % 2 === 1 }))
}

const styles = StyleSheet.create({
  field: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: { flex: 1, fontSize: 16, height: 44, ...noFocusRing },
  list: { paddingHorizontal: 8, paddingBottom: 24 },
  match: {
    marginLeft: 14,
    marginRight: 8,
    marginBottom: 8,
    borderLeftWidth: 2,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    paddingLeft: 10,
    paddingRight: 8,
    paddingVertical: 4,
    gap: 2,
  },
  snippet: { fontSize: 13, lineHeight: 18 },
  more: { fontSize: 12 },
})
