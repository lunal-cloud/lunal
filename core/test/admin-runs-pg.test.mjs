/*
 * Real Postgres integration test for the admin dashboard's agent runs,
 * filtered by agent.
 *
 * Run explicitly against a migrated database:
 *   pnpm --filter core exec tsx test/admin-runs-pg.test.mjs
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const adminKey = 'k'.repeat(40)
process.env.ADMIN_API_KEY = adminKey

const express = (await import('express')).default
const { prisma } = await import('../src/lib/prisma.js')
const { adminRoutes } = await import('../src/admin/index.js')

const tag = randomUUID().slice(0, 8)
// Agents of this test's own, so other rows in the database don't count.
const claude = `claude-${tag}`
const codex = `codex-${tag}`

const server = express().use('/admin/v1', adminRoutes).listen(0)
const runs = async (query) => {
  const res = await fetch(`http://localhost:${server.address().port}/admin/v1/runs?${new URLSearchParams(query)}`, {
    headers: { Authorization: `Bearer ${adminKey}` },
  })
  assert.equal(res.status, 200)
  return res.json()
}
const idsOf = (page) => page.runs.map((run) => run.id)

const user = await prisma.user.create({
  data: { clerkId: `runs_${tag}`, email: `runs-${tag}@example.com`, emailVerified: true, clerkUpdatedAt: new Date() },
})
try {
  const key = (provider, kind = 'AGENT') =>
    prisma.providerCredential.create({ data: { userId: user.id, kind, provider, label: `${provider}-${kind}`, secret: 'x', hint: 'x' } })
  const [claudeKey, codexKey, sandboxKey] = [await key(claude), await key(codex), await key(claude, 'SANDBOX')]

  // A Claude Code task with a chat on the task's agent, one on Codex and one on a key since deleted.
  const task = await prisma.task.create({
    data: {
      userId: user.id,
      title: 'Runs',
      repoFullName: 'acme/app',
      sandboxCredentialId: sandboxKey.id,
      agentCredentialId: claudeKey.id,
      chats: { create: [{ number: 0 }, { number: 1, agentCredentialId: codexKey.id }, { number: 2, agentCredentialId: `gone-${tag}` }] },
    },
    include: { chats: { orderBy: { number: 'asc' } } },
  })
  const [own, other, gone] = task.chats
  let at = Date.now()
  const message = async (chat, data = {}) =>
    (await prisma.taskMessage.create({ data: { taskId: task.id, chatId: chat.id, role: 'AGENT', createdAt: new Date(at++), ...data } })).id
  const claude1 = await message(own)
  const codex1 = await message(other)
  const claude2 = await message(own, { status: 'FAILED' })
  await message(own, { role: 'USER' })
  await message(gone)
  const claude3 = await message(own)

  // The chat's own agent wins over the task's; the task's counts where the chat has none.
  const byCodex = await runs({ agent: codex })
  assert.deepEqual(idsOf(byCodex), [codex1])
  assert.equal(byCodex.total, 1)
  const byClaude = await runs({ agent: claude })
  assert.deepEqual(idsOf(byClaude), [claude3, claude2, claude1])
  assert.equal(byClaude.total, 3)
  assert.ok(byClaude.runs.every((run) => run.agent === claude))

  // With a status.
  const failed = await runs({ agent: claude, status: 'failed' })
  assert.deepEqual(idsOf(failed), [claude2])
  assert.equal(failed.total, 1)

  // Page by page: every run once, and the total stays the same.
  const first = await runs({ agent: claude, limit: '2' })
  assert.deepEqual(idsOf(first), [claude3, claude2])
  assert.equal(first.nextCursor, claude2)
  const second = await runs({ agent: claude, limit: '2', cursor: first.nextCursor })
  assert.deepEqual(idsOf(second), [claude1])
  assert.equal(second.nextCursor, null)
  assert.equal(second.total, 3)

  assert.deepEqual(await runs({ agent: `unknown-${tag}` }), { runs: [], total: 0, nextCursor: null })

  console.log('admin-runs-pg: ok')
} finally {
  server.close()
  await prisma.user.delete({ where: { id: user.id } })
  await prisma.$disconnect()
}
