import { useQueryClient } from '@tanstack/react-query'
import type { UserRequest } from '@lunal/shared'
import { randomUUID } from 'expo-crypto'
import { router, useLocalSearchParams } from 'expo-router'
import { Drawer } from 'expo-router/drawer'
import * as WebBrowser from 'expo-web-browser'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Keyboard, StyleSheet, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import AboveKeyboard from '@/components/AboveKeyboard'
import AppHeader, { HeaderButton } from '@/components/AppHeader'
import Button from '@/components/Button'
import Chip from '@/components/Chip'
import EmptyState from '@/components/EmptyState'
import HideKeyboard from '@/components/HideKeyboard'
import Icon from '@/components/Icon'
import Loader from '@/components/Loader'
import Logo from '@/components/Logo'
import { showActions } from '@/components/Sheet'
import { Text } from '@/components/Text'
import UsageGauge from '@/components/UsageGauge'
import ChatTabs from '@/components/tasks/ChatTabs'
import Composer, { type ComposerCommand } from '@/components/tasks/Composer'
import Conversation, { steersIn } from '@/components/tasks/Conversation'
import { TaskContext } from '@/components/tasks/Markdown'
import RequestCard from '@/components/tasks/RequestCard'
import type { PendingSteer } from '@/components/tasks/timeline'
import { useAccessMenu, useAgentMenu } from '@/components/tasks/useAgentMenu'
import { useBranchMenu } from '@/hooks/useBranchMenu'
import { useHarnesses } from '@/hooks/useHarnesses'
import { useNeedsPlan } from '@/hooks/useNeedsPlan'
import { type MessagePicks, usePrepareMessage } from '@/hooks/usePrepareTask'
import { effortChoices, resolveModel } from '@/hooks/useProviders'
import {
  fileIndexQuery,
  isPendingChat,
  newChatId,
  taskFilesKey,
  type Task,
  type TaskChat,
  useCloseChat,
  useCreateChat,
  useNewChats,
  useReplyToAgent,
  useSendMessage,
  useStopRun,
  useTask,
  useUpdateTask,
} from '@/hooks/useTasks'
import { useSettings } from '@/hooks/useSettings'
import { apiErrorCode, apiErrorMessage } from '@/lib/api'
import { useAttachments } from '@/lib/attachments'
import { confirmDestructive, haptics, notify } from '@/lib/feedback'
import { lastChat, onOpenChat, rememberChat } from '@/lib/lastChat'
import { type LiveRun, useLivePart } from '@/lib/liveRun'
import { getPref, setPref, useAccessMode, usePref } from '@/lib/prefs'
import { useColors } from '@/lib/theme'

/** A task: its chats with the agent. Its files, changes, terminal, browser and desktop open from the header. */
export default function TaskScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const task = useTask(id)

  if (task.data) return <OpenTask key={task.data.id} task={task.data} />
  const missing = apiErrorCode(task.error) === 'not_found'
  return (
    <>
      <Drawer.Screen options={{ header: () => <AppHeader title="" /> }} />
      {task.isLoading ? (
        <Loader />
      ) : (
        <EmptyState
          ios="exclamationmark.circle"
          md="error"
          title={missing ? 'Task not found' : "Couldn't load this task"}
          line={missing ? "It doesn't exist or was deleted." : apiErrorMessage(task.error)}
        >
          <View style={styles.retry}>
            {missing ? (
              <Button label="Start a new task" variant="secondary" onPress={() => router.navigate('/')} />
            ) : (
              <Button label="Try again" variant="secondary" loading={task.isFetching} onPress={() => void task.refetch()} />
            )}
          </View>
        </EmptyState>
      )}
    </>
  )
}

const draftKey = (chatId: string) => `lunal.draft.${chatId}`
const NO_REQUESTS: UserRequest[] = []
const NO_STEERS: PendingSteer[] = []
const waitingIn = (live: LiveRun | null) => (!live ? null : live.run.status === 'running' ? live.run.waiting : NO_REQUESTS)

function OpenTask({ task }: { task: Task }) {
  const c = useColors()
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()

  // The chat it was left on, else its first.
  const [chatId, setChatId] = useState(() => lastChat(task.id) ?? task.chats[0]?.id)
  // Kept for the moment a picked chat isn't in the task yet (a new one, a frame before it's added).
  const [shownId, setShownId] = useState(chatId)
  const chat = task.chats.find((x) => x.id === chatId) ?? task.chats.find((x) => x.id === shownId) ?? task.chats[0]
  if (chat && chat.id !== shownId) setShownId(chat.id)
  const messages = task.messages.filter((message) => message.chatId === chat?.id)
  const running = chat?.status === 'RUNNING'
  const lastReply = messages.findLast((message) => message.role === 'AGENT')
  const liveMessageId = running && lastReply?.status === 'RUNNING' && !lastReply.id.startsWith('pending-') ? lastReply.id : undefined
  const waiting =
    useLivePart(task.id, chat?.id, liveMessageId, waitingIn) ??
    (lastReply?.status === 'RUNNING' ? lastReply.run?.waiting : null) ??
    NO_REQUESTS

  /** A message is being typed: what the agent asks folds up, to leave room over the keyboard. */
  const [typing, setTyping] = useState(false)
  const selectChat = (id: string) => {
    setChatId(id)
    // The box of the chat that's left goes away without a word.
    if (id !== chat?.id) setTyping(false)
    if (!isPendingChat(id)) rememberChat(task.id, id)
  }

  // Opened from a notification or search, on a chat of theirs.
  useEffect(
    () =>
      onOpenChat(task.id, (id) => {
        setChatId(id)
        setTyping(false)
      }),
    [task.id],
  )

  // The agent changes files while it runs: read them again when a run ends. Its account's limits change too.
  const [lastStatus, setLastStatus] = useState(task.status)
  const ended = lastStatus === 'RUNNING' && task.status !== 'RUNNING'
  if (lastStatus !== task.status) setLastStatus(task.status)
  useEffect(() => {
    if (!ended) return
    void queryClient.invalidateQueries({ queryKey: taskFilesKey(task.id) })
    void queryClient.invalidateQueries({ queryKey: ['task-git', task.id] })
    void queryClient.invalidateQueries({ queryKey: ['provider-credentials'] })
  }, [ended, queryClient, task.id])

  const send = useSendMessage(task.id)
  const settings = useSettings()
  const needsPlan = useNeedsPlan()
  const stop = useStopRun(task.id)
  const createChat = useCreateChat(task.id)
  const closeChat = useCloseChat(task.id)
  const reply = useReplyToAgent(task.id)
  const newChats = useNewChats(task.id)
  const attachments = useAttachments()
  const [access, setAccess] = useAccessMode()
  const accessMenu = useAccessMenu(access, setAccess)
  const branch = useBranchMenu(task)

  // Each chat's picks before they're sent: its harness (while it has no messages), model and effort.
  const [picks, setPicks] = useState<Record<string, { harness?: string; model?: string; effort?: string }>>({})
  const { harnesses, agentOf, commandsOf, modelsListed, modelsDiscovering } = useHarnesses()
  const harnessOf = (x: TaskChat) => picks[x.id]?.harness ?? x.agentCredentialId ?? task.agentCredentialId
  const pick = chat ? (picks[chat.id] ?? {}) : {}
  const harness = chat ? harnessOf(chat) : task.agentCredentialId
  const ownHarness = harness === task.agentCredentialId
  const agent = agentOf(harness)
  const model = resolveModel(agent.info, pick.model ?? chat?.model ?? (ownHarness ? task.model : null) ?? '')
  const effort = pick.effort ?? chat?.effort ?? (ownHarness ? task.effort : null) ?? ''
  const setPick = (patch: { harness?: string; model?: string; effort?: string }) =>
    chat && setPicks((all) => ({ ...all, [chat.id]: { ...all[chat.id], ...patch } }))
  // A chat picks its harness before its first message; then only another account for the same agent.
  const sameAgent = harnesses.filter((h) => !h.disabled && h.agent === agent.id)
  const agentMenu = useAgentMenu({
    agent: agent.info,
    harnesses: chat ? (messages.length === 0 ? harnesses : sameAgent.length > 1 ? sameAgent : undefined) : undefined,
    harness,
    harnessLocked: isPendingChat(chat?.id) || running,
    onHarnessChange: (id) => setPick({ harness: id, model: '', effort: '' }),
    model,
    effort,
    onSelect: setPick,
    modelsListed: modelsListed(harness),
    modelsDiscovering: modelsDiscovering(harness),
  })

  // Messages sent to steer a running chat: shown at the end at once, until its run shows them.
  const [steering, setSteering] = useState<Record<string, PendingSteer[]>>({})
  // A chat that stopped with steers its runs never showed: they didn't reach the agent, so their text goes back in the box.
  useEffect(() => {
    for (const [id, items] of Object.entries(steering)) {
      if (!items.length || task.chats.find((x) => x.id === id)?.status === 'RUNNING') continue
      const shown = steersIn(task.messages.filter((message) => message.chatId === id).map((message) => message.run))
      const lost = items.filter((item) => item.sent && !shown.has(`steer-${item.id}`))
      setSteering((all) => ({ ...all, [id]: (all[id] ?? []).filter((item) => !item.sent) }))
      if (!lost.length) continue
      setPref(draftKey(id), [getPref(draftKey(id)).trim(), ...lost.map((item) => item.text)].filter(Boolean).join('\n\n'))
      notify(
        lost.length === 1 ? 'Your message didn’t reach the agent' : 'Your messages didn’t reach the agent',
        'It’s back in the box, to send again.',
      )
    }
    // Only when a chat's status changes: what's in the runs is read then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.chats])

  // An effort the model doesn't take (picked for another model) becomes the model's own default.
  const { efforts, defaultEffort } = effortChoices(agent.info, model)
  const sentEffort = !effort || efforts.includes(effort) ? effort : defaultEffort
  // While a follow-up is typed, its sandbox is woken and its agent started. At work, both are up.
  const canPrepare =
    settings.data?.prepareAhead &&
    !running &&
    !isPendingChat(chat?.id) &&
    !newChats.includes(chat?.id ?? '') &&
    !task.archived &&
    !send.isPending

  /** `now`: the agent drops what it's doing for it, instead of getting to it at its next step. */
  const submit = async (text: string, now = false) => {
    if (!chat) return
    const target = chat.id
    const key = draftKey(target)
    const files = await attachments.take().catch(() => null)
    if (!files) return notify("Couldn't read those files", 'Remove them and add them again.')
    setPref(key, '')
    // While the agent works, the message steers it.
    const steerId = running ? randomUUID() : undefined
    const settle = (keep: boolean) =>
      steerId &&
      setSteering((all) => ({
        ...all,
        [target]: (all[target] ?? []).flatMap((item) => (item.id !== steerId ? [item] : keep ? [{ ...item, sent: true }] : [])),
      }))
    if (steerId) setSteering((all) => ({ ...all, [target]: [...(all[target] ?? []), { id: steerId, text, files: files.info }] }))
    try {
      const sent = await send.mutateAsync({
        prompt: text,
        model,
        effort: sentEffort,
        chatId: target,
        access,
        agentCredentialId: pick.harness,
        attachments: files.payload.length ? files.payload : undefined,
        attachmentInfo: files.info,
        steerId,
        now: (now && !!steerId) || undefined,
      })
      settle(sent.steered)
    } catch (error) {
      settle(false)
      if (!getPref(key)) setPref(key, text)
      files.restore()
      haptics.error()
      if (apiErrorCode(error) === 'license_required') needsPlan()
      else notify("Couldn't send", apiErrorMessage(error))
    }
  }

  const onNewChat = async () => {
    const id = newChatId()
    const previous = chat?.id
    selectChat(id)
    try {
      await createChat.mutateAsync(id)
    } catch (error) {
      setChatId((current) => (current === id ? previous : current))
      notify("Couldn't open a new chat", apiErrorMessage(error))
    }
  }
  const onCloseChat = async (id: string) => {
    const index = task.chats.findIndex((x) => x.id === id)
    if (
      task.messages.some((message) => message.chatId === id) &&
      !(await confirmDestructive('Close this chat?', 'Its messages are deleted.', 'Close chat'))
    )
      return
    const previous = chat?.id
    const neighbor = (task.chats[index + 1] ?? task.chats[index - 1])?.id
    if (id === previous && neighbor) selectChat(neighbor)
    setPref(draftKey(id), '')
    closeChat.mutate(id, {
      onError: (error) => {
        setChatId(previous)
        notify("Couldn't close the chat", apiErrorMessage(error))
      },
    })
  }

  const loadFiles = useCallback(async () => (await queryClient.fetchQuery(fileIndexQuery(task.id))).paths, [queryClient, task.id])
  const own: ComposerCommand[] = [
    { name: 'model', description: 'Choose a model', open: () => agentMenu.open('model') },
    ...(agentMenu.efforts.length ? [{ name: 'effort', description: 'Choose the effort', open: () => agentMenu.open('effort') }] : []),
    { name: 'access', description: 'Choose what the agent may do without asking', open: () => accessMenu.open() },
  ]
  const openViews = useViewsMenu(task, () => void onNewChat())
  const update = useUpdateTask(task.id)
  const request = waiting[0]

  const taskContext = useMemo(
    () => ({ taskId: task.id, root: task.workPath ?? task.sandbox?.workPath }),
    [task.id, task.workPath, task.sandbox?.workPath],
  )

  return (
    <TaskContext.Provider value={taskContext}>
      <Drawer.Screen
        options={{
          header: () => (
            <AppHeader
              title={task.title}
              right={
                <HeaderButton label="Files, changes, terminal and more" onPress={() => openViews()}>
                  <Icon ios="square.grid.2x2" md="grid_view" size={20} color={c.foreground} />
                </HeaderButton>
              }
            />
          ),
        }}
      />
      {task.chats.length > 0 && (
        <ChatTabs
          chats={task.chats}
          activeId={chat?.id}
          agentOf={(x) => agentOf(harnessOf(x))}
          onSelect={selectChat}
          onNew={task.archived ? undefined : () => void onNewChat()}
          onClose={(id) => void onCloseChat(id)}
          canClose={(id) => task.chats.length > 1 && !isPendingChat(id) && !newChats.includes(id)}
        />
      )}
      {/* Moves up under the tabs as one piece with the keyboard, on the UI thread, and is never laid out again for it. */}
      <AboveKeyboard slide rest={Math.max(insets.bottom, 10)} gap={8}>
        {chat && (
          <View style={styles.fill}>
            <Conversation
              key={chat.id}
              taskId={task.id}
              chatId={chat.id}
              messages={messages}
              messageId={liveMessageId}
              steers={steering[chat.id] ?? NO_STEERS}
              emptyAgent={agent.id}
            />
            <HideKeyboard floating />
          </View>
        )}
        <View style={[styles.bottom, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          {task.archived ? (
            <View style={[styles.archived, { backgroundColor: c.wash }]}>
              <Text style={[styles.note, { color: c.fgMuted }]}>This task is archived.</Text>
              <Button
                small
                variant="secondary"
                label="Unarchive"
                onPress={() =>
                  update.mutate({ archived: false }, { onError: (error) => notify("Couldn't unarchive it", apiErrorMessage(error)) })
                }
              />
            </View>
          ) : (
            <>
              {task.hasSnapshot && !running && (
                <Text style={[styles.note, styles.snapshot, { color: c.fgSubtle }]}>
                  This task's sandbox was cleaned up after going unused. Your work is saved, and your next message restores it.
                </Text>
              )}
              {chat && request && (
                <RequestCard
                  key={request.id}
                  request={request}
                  more={waiting.length - 1}
                  folded={typing}
                  onUnfold={() => {
                    setTyping(false)
                    Keyboard.dismiss()
                  }}
                  onReply={(answer) =>
                    reply.mutateAsync({ chatId: chat.id, requestId: request.id, reply: answer }).catch((error: unknown) => {
                      notify("Couldn't answer the agent", apiErrorMessage(error))
                      throw error
                    })
                  }
                />
              )}
              {chat && (
                <Prepare
                  key={`prepare-${chat.id}`}
                  taskId={task.id}
                  chatId={chat.id}
                  picks={canPrepare ? { chatId: chat.id, model, effort: sentEffort, access, agentCredentialId: pick.harness } : null}
                />
              )}
              {chat && (
                <Composer
                  key={chat.id}
                  draftKey={draftKey(chat.id)}
                  onSubmit={(text) => void submit(text)}
                  onSendNow={running ? (text) => void submit(text, true) : undefined}
                  onFocusChange={setTyping}
                  pending={send.isPending}
                  onStop={
                    running
                      ? () => stop.mutate(chat.id, { onError: (error) => notify("Couldn't stop the agent", apiErrorMessage(error)) })
                      : undefined
                  }
                  stopping={stop.isPending}
                  disabled={isPendingChat(chat.id)}
                  placeholder={running ? 'Send a message to steer it…' : 'Ask for a follow-up…'}
                  commands={commandsOf(harness)}
                  own={own}
                  loadFiles={task.sandbox?.workPath ? loadFiles : undefined}
                  attachments={attachments}
                  footer={
                    <Chip
                      small
                      name="Model"
                      label={agentMenu.label}
                      icon={<Logo id={agentMenu.mark} size={13} />}
                      onPress={() => agentMenu.open()}
                    />
                  }
                />
              )}
              <View style={styles.under}>
                {branch.label ? (
                  <Chip
                    name="Branch"
                    mono
                    label={branch.label}
                    detail={branch.more ? `+${branch.more}` : undefined}
                    locked={running}
                    icon={<Icon ios="arrow.triangle.branch" md="account_tree" size={13} color={c.fgSubtle} />}
                    onPress={() => branch.open()}
                  />
                ) : null}
                <View style={styles.spacer} />
                <Chip name="Access" label={accessMenu.label} onPress={() => accessMenu.open()} />
                <UsageGauge />
              </View>
            </>
          )}
        </View>
      </AboveKeyboard>
    </TaskContext.Provider>
  )
}

/** Follows the box's text on its own, so the screen isn't drawn again with every key. */
function Prepare({ taskId, chatId, picks }: { taskId: string; chatId: string; picks: MessagePicks | null }) {
  const [text] = usePref(draftKey(chatId))
  usePrepareMessage(taskId, chatId, text, picks)
  return null
}

/** The task's other views, and its pull requests, in a sheet from the header. */
function useViewsMenu(task: Task, onNewChat: () => void) {
  const c = useColors()
  const ready = !!task.sandbox?.workPath || task.hasSnapshot
  const icon = (ios: Parameters<typeof Icon>[0]['ios'], md: Parameters<typeof Icon>[0]['md'], color = c.foreground) => (
    <Icon ios={ios} md={md} size={24} color={color} />
  )
  const view = (name: 'changes' | 'files' | 'terminal' | 'browser' | 'desktop') => () =>
    router.push({ pathname: `/tasks/[id]/${name}`, params: { id: task.id } })
  const prs = (task.sandbox?.repos ?? []).flatMap((repo) =>
    repo.pullRequestUrl ? [{ repo: repo.fullName, url: repo.pullRequestUrl }] : [],
  )
  return () =>
    showActions(
      'Open',
      [
        { label: 'New chat', icon: icon('plus.bubble', 'add_comment'), disabled: task.archived, onPress: onNewChat },
        { label: 'Changes', icon: icon('arrow.triangle.branch', 'account_tree'), disabled: !ready, onPress: view('changes') },
        { label: 'Files', icon: icon('folder', 'folder'), disabled: !ready, onPress: view('files') },
        { label: 'Terminal', icon: icon('terminal', 'terminal'), disabled: !ready, onPress: view('terminal') },
        { label: 'Browser', icon: icon('globe', 'language'), disabled: !ready, onPress: view('browser') },
        { label: 'Desktop', icon: icon('display', 'desktop_windows'), disabled: !ready, onPress: view('desktop') },
        ...prs.map((pr) => ({
          label: prs.length > 1 ? `PR in ${pr.repo}` : 'View pull request',
          icon: icon('arrow.triangle.pull', 'merge', c.success),
          onPress: () => void WebBrowser.openBrowserAsync(pr.url),
        })),
      ],
      { tiles: true, note: ready ? undefined : "The dimmed ones need the task's sandbox." },
    )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  retry: { marginTop: 12, minWidth: 140 },
  bottom: { paddingHorizontal: 10, paddingTop: 6 },
  under: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingTop: 6, paddingHorizontal: 2 },
  spacer: { flex: 1 },
  note: { fontSize: 13, lineHeight: 18 },
  snapshot: { textAlign: 'center', paddingHorizontal: 16, paddingBottom: 8 },
  archived: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderRadius: 12,
    paddingLeft: 14,
    paddingRight: 8,
    paddingVertical: 8,
  },
})
