import assert from 'node:assert/strict'
import { prisma } from '../src/lib/prisma.js'
import { refreshSlackPullRequests } from '../src/services/slack-pull-requests.js'
import { deliverSlackThreadCard } from '../src/services/slack-thread-card.js'

export const checkSlackPullRequests = async ({ installationId, channelId, owner, calls }) => {
  const where = { installationId_slackChannelId: { installationId, slackChannelId: channelId } }
  const branch = 'lunal/verified-fixture'
  const sandbox = await prisma.sandbox.create({
    data: {
      userId: owner.user.id,
      credentialId: owner.sandbox.id,
      provider: 'modal',
      repos: [{ fullName: 'example/test', baseBranch: 'main', branch, path: '/fixture', pullRequestUrl: null }],
    },
  })
  const task = await prisma.task.create({
    data: {
      title: 'PR disclosure fixture',
      userId: owner.user.id,
      repoFullName: 'example/test',
      agentCredentialId: owner.agent.id,
      sandboxCredentialId: owner.sandbox.id,
      sandboxId: sandbox.id,
      chats: { create: { number: 0, status: 'IDLE' } },
    },
    include: { chats: true },
  })
  const chatId = task.chats[0].id
  await prisma.taskMessage.create({
    data: { taskId: task.id, chatId, role: 'AGENT', status: 'DONE', content: 'A bounded fixture summary.' },
  })
  const root = '1771111212.000099'
  const binding = await prisma.slackTaskBinding.create({
    data: {
      installationId,
      channelId,
      taskId: task.id,
      chatId,
      ownerId: owner.user.id,
      threadTs: root,
      activeThreadTs: root,
    },
  })
  const fixtureCalls = () => calls.filter(({ body }) => body.thread_ts === root)
  const origFetch = globalThis.fetch
  let head = '1234567890123456789012345678901234567890'
  let checkedHead = head
  let state = 'OPEN'
  let reviewDecision = 'REVIEW_REQUIRED'
  let revoked = false
  globalThis.fetch = async (url, options) => {
    const endpoint = new URL(String(url))
    if (endpoint.hostname !== 'api.github.com') return origFetch(url, options)
    if (endpoint.pathname === '/repos/example/test/pulls') {
      assert.equal(endpoint.searchParams.get('head'), `example:${branch}`)
      return Response.json([1, 2, 3, 4].map((number) => ({ number })))
    }
    if (endpoint.pathname !== '/graphql') return origFetch(url, options)
    const {
      variables: { number },
    } = JSON.parse(options.body)
    if (revoked) return Response.json({ errors: [{ message: 'Fixture access revoked' }] })
    const repository = { nameWithOwner: 'example/test', visibility: number === 4 ? 'PRIVATE' : 'PUBLIC' }
    return Response.json({
      data: {
        repository: {
          pullRequest: {
            number,
            repository,
            headRepository: repository,
            headRefName: number === 3 ? 'unrelated-branch' : branch,
            headRefOid: head,
            state,
            isDraft: false,
            reviewDecision,
            commits: { nodes: [{ commit: { oid: checkedHead, statusCheckRollup: { state: 'SUCCESS' } } }] },
          },
        },
      },
    })
  }
  try {
    await deliverSlackThreadCard(task.id, {})
    assert.doesNotMatch(JSON.stringify(fixtureCalls()), /bounded fixture summary/)
    await prisma.slackChannelRule.update({ where, data: { outputMode: 'SUMMARY', policyVersion: { increment: 1 } } })
    await refreshSlackPullRequests(task.id)
    const rows = await prisma.slackPullRequest.findMany({ where: { bindingId: binding.id }, orderBy: { number: 'asc' } })
    assert.deepEqual(
      rows.map(({ number }) => number),
      [1, 2],
    )
    assert.equal(fixtureCalls().filter(({ body }) => body.text.startsWith('GitHub PR #')).length, 2)
    const edits = () => calls.filter(({ name, body }) => name === 'chat.update' && rows.some(({ cardTs }) => cardTs === body.ts))
    head = '2222222222222222222222222222222222222222'
    await refreshSlackPullRequests(task.id)
    assert.match(edits().at(-1).body.text, /Checks: Unknown/)
    assert.doesNotMatch(edits().at(-1).body.text, /SUCCESS/)
    revoked = true
    await refreshSlackPullRequests(task.id)
    assert.match(edits().at(-1).body.text, /Last checked/)
    assert.doesNotMatch(JSON.stringify(edits().at(-1).body), /github.com/)
    revoked = false
    checkedHead = head
    state = 'MERGED'
    reviewDecision = 'APPROVED'
    await refreshSlackPullRequests(task.id)
    assert.match(edits().at(-1).body.text, /MERGED.*\nChecks: SUCCESS.*APPROVED/)
    assert.equal(await prisma.slackPullRequest.count({ where: { bindingId: binding.id, terminal: true } }), 2)
    assert.ok(await prisma.task.findUnique({ where: { id: task.id } }))
    await prisma.slackChannelRule.update({ where, data: { outputMode: 'STATUS_AND_LINK', policyVersion: { increment: 1 } } })
    await refreshSlackPullRequests(task.id)
    assert.doesNotMatch(JSON.stringify(edits().at(-1).body), /github.com/)
  } finally {
    globalThis.fetch = origFetch
    await prisma.slackChannelRule.update({ where, data: { outputMode: null, policyVersion: { increment: 1 } } })
    await prisma.slackDelivery.deleteMany({ where: { key: { in: [`card:${task.id}`, `pull_requests:${task.id}`] } } })
    await prisma.task.delete({ where: { id: task.id } })
    await prisma.sandbox.delete({ where: { id: sandbox.id } })
  }
}
