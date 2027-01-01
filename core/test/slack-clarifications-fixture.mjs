import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { DAEMON_PATH, PROTOCOL_VERSION } from '@lunal/shared'
import { Requests } from '../../daemon/src/agents/driver.js'
import { daemonToken } from '../src/lib/crypto.js'
import { prisma } from '../src/lib/prisma.js'
import { activeAgentRequests, resumeAgentRun } from '../src/services/agent-run-service.js'
import { handleDaemonUpgrade, waitForDaemon } from '../src/services/daemon-gateway.js'
import { syncSlackThreadCard } from '../src/services/slack-thread-card.js'
import { answerAgent } from '../src/services/task-service.js'

/** A local socket carrying real daemon envelopes, with the driver’s request queue and no sandbox provider. */
export const checkSlackClarifications = async ({
  server,
  binding,
  owner,
  teamId,
  appId,
  person,
  otherPerson,
  dmId,
  calls,
  post,
  until,
}) => {
  const sandbox = await prisma.sandbox.create({
    data: { userId: owner.user.id, credentialId: owner.sandbox.id, provider: owner.sandbox.provider, status: 'RUNNING' },
  })
  await prisma.task.update({ where: { id: binding.taskId }, data: { sandboxId: sandbox.id } })
  const runMessage = await prisma.taskMessage.create({
    data: { taskId: binding.taskId, chatId: binding.chatId, role: 'AGENT', status: 'RUNNING' },
  })
  const runId = runMessage.id
  const bindingCard = (await prisma.slackTaskBinding.findUniqueOrThrow({ where: { id: binding.id } })).cardTs
  await prisma.taskChat.update({ where: { id: binding.chatId }, data: { status: 'RUNNING' } })
  server.on('upgrade', handleDaemonUpgrade)
  const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}${DAEMON_PATH}`)
  let seq = 0
  let legacy = false
  let legacyReplies = 0
  const overlapping = []
  const emit = (event) =>
    socket.send(JSON.stringify({ type: 'event', event: 'agent.event', data: { seq: ++seq, event: { ...event, runId, at: Date.now() } } }))
  const driver = new Requests(() => emit)
  socket.on('message', (data) => {
    const packet = JSON.parse(data.toString())
    if (packet.type === 'notify' && packet.method === 'agent.input' && packet.params.input.type === 'reply') {
      legacyReplies++
      driver.answer(packet.params.input.requestId, packet.params.input.reply)
    }
    if (packet.type !== 'request') return
    const response = { type: 'response', id: packet.id, ok: true }
    if (packet.method === 'agent.replay') {
      socket.send(JSON.stringify({ ...response, result: { events: [], ended: false } }))
      return
    }
    assert.equal(packet.method, 'agent.reply')
    assert.equal(packet.params.chatId, binding.chatId)
    assert.equal(packet.params.runId, runId)
    if (legacy) {
      socket.send(JSON.stringify({ ...response, ok: false, error: { code: 'unknown_method', message: 'unsupported' } }))
      return
    }
    if (packet.params.requestId === 'ack-race') {
      // Force both RPCs to reach the daemon before either can emit request.close.
      overlapping.push(packet)
      if (overlapping.length < 2) return
      for (const candidate of overlapping) {
        socket.send(
          JSON.stringify({
            ...response,
            id: candidate.id,
            result: { accepted: driver.answer(candidate.params.requestId, candidate.params.reply) },
          }),
        )
      }
      return
    }
    socket.send(JSON.stringify({ ...response, result: { accepted: driver.answer(packet.params.requestId, packet.params.reply) } }))
  })
  try {
    await once(socket, 'open')
    socket.send(JSON.stringify({ type: 'hello', token: daemonToken(sandbox.id, 0), protocol: PROTOCOL_VERSION, version: 'fixture' }))
    assert.equal(await waitForDaemon(sandbox.id, 2500), true)
    await resumeAgentRun({
      userId: owner.user.id,
      taskId: binding.taskId,
      chatId: binding.chatId,
      messageId: runId,
      sandboxId: sandbox.id,
      startedAt: Date.now(),
      onEnd: async () => {
        await prisma.taskMessage.update({ where: { id: runId }, data: { status: 'DONE' } })
        await prisma.taskChat.update({ where: { id: binding.chatId }, data: { status: 'IDLE' } })
        await syncSlackThreadCard(binding.taskId, { chatId: binding.chatId })
      },
    })

    const waitNotice = async (id) => {
      const record = await until(() => prisma.slackInputNotice.findFirst({ where: { bindingId: binding.id, runId, requestId: id } }))
      const post = await until(() =>
        calls.find(
          ({ name, body }) =>
            name === 'chat.postMessage' &&
            body.channel === dmId &&
            body.blocks?.some(({ elements }) =>
              elements?.some(({ value, url }) => value === record.id || (url && new URL(url).searchParams.get('request') === id)),
            ),
        ),
      )
      return { record, post, action: post.body.blocks.at(-1).elements[0] }
    }
    const openAnswer = async (action, userId = person) => {
      const start = calls.length
      assert.equal(
        await post('interactions', {
          type: 'block_actions',
          api_app_id: appId,
          team: { id: teamId },
          user: { id: userId },
          channel: { id: dmId },
          trigger_id: `answer-${start}`,
          actions: [action],
        }),
        200,
      )
      return (await until(() => calls.slice(start).find(({ name }) => name === 'views.update'))).body
    }
    const submitAnswer = async (opened, fields) => {
      const start = calls.length
      assert.equal(
        await post('interactions', {
          type: 'view_submission',
          api_app_id: appId,
          team: { id: teamId },
          user: { id: person },
          view: { ...opened.view, id: opened.view_id, state: { values: { answer: { value: fields } } } },
        }),
        200,
      )
      return start
    }
    const modalResult = (start, viewId) =>
      until(() => calls.slice(start).find(({ name, body }) => name === 'views.update' && body.view_id === viewId))
    const webReply = (id, reply) => answerAgent(owner.user.id, binding.taskId, binding.chatId, id, reply, { runId })

    const text = driver.ask({ kind: 'text', id: 'text-one', question: 'Fixture question visible only in the private modal?' })
    const first = await waitNotice('text-one')
    const waitingCard = await until(() =>
      calls.find(({ name, body }) => name === 'chat.update' && body.ts === bindingCard && body.text.startsWith('Waiting for input')),
    )
    assert.doesNotMatch(JSON.stringify([first.post, waitingCard]), /Fixture question/)
    const otherView = await openAnswer(first.action, otherPerson)
    assert.doesNotMatch(JSON.stringify(otherView.view), /Fixture question/)
    assert.equal(otherView.view.submit, undefined)
    const textView = await openAnswer(first.action)
    assert.match(JSON.stringify(textView.view), /Fixture question/)
    const staleView = await openAnswer(first.action)
    const textStart = await submitAnswer(textView, { value: 'Slack answer' })
    assert.match(JSON.stringify(await modalResult(textStart, textView.view_id)), /Answer sent/)
    assert.deepEqual(await text, { kind: 'text', text: 'Slack answer' })
    await until(() => !activeAgentRequests(binding.chatId)?.waiting.some(({ id }) => id === 'text-one'))
    const staleStart = await submitAnswer(staleView, { value: 'Old answer' })
    assert.match(JSON.stringify(await modalResult(staleStart, staleView.view_id)), /no longer available/)

    const choice = driver.ask({
      kind: 'choice',
      id: 'race',
      question: 'Which option?',
      multiple: false,
      options: [
        { id: 'slack', label: 'Slack' },
        { id: 'web', label: 'Lunal' },
      ],
    })
    const race = await waitNotice('race')
    const raceView = await openAnswer(race.action)
    assert.equal(raceView.view.blocks.at(-1).element.type, 'static_select')
    const [raceStart, webResult] = await Promise.all([
      submitAnswer(raceView, { selected_option: { value: '0' } }),
      webReply('race', { kind: 'choice', chosen: ['web'] }).then(
        () => true,
        (error) => {
          assert.equal(error.code, 'request_gone')
          return false
        },
      ),
    ])
    assert.deepEqual(await choice, { kind: 'choice', chosen: [webResult ? 'web' : 'slack'] })
    const raceResult = JSON.stringify(await modalResult(raceStart, raceView.view_id))
    assert.match(raceResult, webResult ? /no longer available/ : /Answer sent/)

    const ackRace = driver.ask({ kind: 'text', id: 'ack-race', question: 'Which answer is first?' })
    await waitNotice('ack-race')
    const overlaps = await Promise.allSettled([
      webReply('ack-race', { kind: 'text', text: 'First candidate' }),
      webReply('ack-race', { kind: 'text', text: 'Second candidate' }),
    ])
    assert.equal(overlapping.length, 2)
    assert.equal(overlaps.filter(({ status }) => status === 'fulfilled').length, 1)
    assert.equal(overlaps.find(({ status }) => status === 'rejected').reason.code, 'request_gone')
    assert.deepEqual(await ackRace, overlapping[0].params.reply)

    const multiple = driver.ask({
      kind: 'choice',
      id: 'multiple',
      question: 'Which options?',
      multiple: true,
      options: [
        { id: 'first', label: 'First' },
        { id: 'second', label: 'Second' },
      ],
    })
    const multi = await waitNotice('multiple')
    const multiView = await openAnswer(multi.action)
    assert.equal(multiView.view.blocks.at(-1).element.type, 'multi_static_select')
    const forged = await submitAnswer(multiView, { selected_options: [{ value: '99' }] })
    assert.match(JSON.stringify(await modalResult(forged, multiView.view_id)), /no longer available/)
    assert.ok(activeAgentRequests(binding.chatId)?.waiting.some(({ id }) => id === 'multiple'))
    const reopenedMulti = await openAnswer(multi.action)
    const multiStart = await submitAnswer(reopenedMulti, { selected_options: [{ value: '1' }, { value: '0' }] })
    assert.match(JSON.stringify(await modalResult(multiStart, reopenedMulti.view_id)), /Answer sent/)
    assert.deepEqual(await multiple, { kind: 'choice', chosen: ['second', 'first'] })

    const permission = driver.ask({ kind: 'permission', id: 'permission', action: 'shell', summary: 'Private command details' })
    const approval = await waitNotice('permission')
    const url = new URL(approval.action.url)
    assert.equal(url.searchParams.get('chat'), binding.chatId)
    assert.equal(url.searchParams.get('run'), runId)
    assert.equal(url.searchParams.get('request'), 'permission')
    assert.doesNotMatch(JSON.stringify(approval.post), /Private command/)
    const preview = await openAnswer({ action_id: 'lunal_answer_question', value: approval.record.id })
    assert.equal(preview.view.submit, undefined)
    await webReply('permission', { kind: 'permission', decision: 'deny' })
    assert.deepEqual(await permission, { kind: 'permission', decision: 'deny' })

    // A mute suppresses automatic private notices. Unmute reads the same live
    // run, shows its current wait state and delivers one notice for the request.
    await prisma.slackTaskBinding.update({
      where: { id: binding.id },
      data: { mutedAt: new Date(), controlVersion: { increment: 1 } },
    })
    const mutedQuestion = driver.ask({ kind: 'text', id: 'muted-question', question: 'Wait until unmuted' })
    await until(() => activeAgentRequests(binding.chatId)?.waiting.some(({ id }) => id === 'muted-question'))
    await syncSlackThreadCard(binding.taskId, { chatId: binding.chatId })
    assert.equal(await prisma.slackInputNotice.count({ where: { bindingId: binding.id, requestId: 'muted-question' } }), 0)
    await prisma.slackTaskBinding.update({
      where: { id: binding.id },
      data: { mutedAt: null, controlVersion: { increment: 1 } },
    })
    await syncSlackThreadCard(binding.taskId, { chatId: binding.chatId })
    const unmuted = await waitNotice('muted-question')
    await syncSlackThreadCard(binding.taskId, { chatId: binding.chatId })
    assert.equal(
      calls.filter(
        ({ name, body }) =>
          name === 'chat.postMessage' && body.blocks?.some(({ elements }) => elements?.some(({ value }) => value === unmuted.record.id)),
      ).length,
      1,
    )
    await webReply('muted-question', { kind: 'text', text: 'Answered after unmute' })
    assert.deepEqual(await mutedQuestion, { kind: 'text', text: 'Answered after unmute' })

    legacy = true
    const older = driver.ask({ kind: 'text', id: 'older', question: 'Older daemon question' })
    const olderNotice = await waitNotice('older')
    const olderView = await openAnswer(olderNotice.action)
    const olderStart = await submitAnswer(olderView, { value: 'Use old protocol' })
    assert.match(JSON.stringify(await modalResult(olderStart, olderView.view_id)), /only accept answers in Lunal/)
    assert.equal(legacyReplies, 0)
    await webReply('older', { kind: 'text', text: 'Still works in Lunal' })
    assert.deepEqual(await older, { kind: 'text', text: 'Still works in Lunal' })
    assert.equal(legacyReplies, 1)

    emit({ type: 'run.end', result: 'done' })
    await until(async () => (await prisma.taskChat.findUniqueOrThrow({ where: { id: binding.chatId } })).status === 'IDLE')
    await until(() => !activeAgentRequests(binding.chatId))
  } finally {
    if (socket.readyState === WebSocket.OPEN && activeAgentRequests(binding.chatId)) {
      driver.drop()
      emit({ type: 'run.end', result: 'stopped' })
      await until(() => !activeAgentRequests(binding.chatId))
    }
    if (socket.readyState !== WebSocket.CLOSED) {
      const closed = once(socket, 'close')
      socket.terminate()
      await closed
    }
    server.off('upgrade', handleDaemonUpgrade)
  }
}
