import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { enqueueSlackDelivery, processSlackDelivery } from '../src/services/slack-delivery.js'
import { prisma } from '../src/lib/prisma.js'

export const checkSlackDelivery = async () => {
  const scope = `fixture:${randomUUID()}`
  const first = `${scope}:1`
  const second = `${scope}:2`
  const seen = []
  const availableAt = new Date(Date.now() - 1000)
  try {
    // Simulate losing a worker after it took the job, before running its handler.
    await enqueueSlackDelivery('event', first, scope, { prompt: 'private fixture text' }, { availableAt })
    await enqueueSlackDelivery('event', first, scope, { prompt: 'duplicate' }, { availableAt })
    await enqueueSlackDelivery('event', second, scope, { prompt: 'next' }, { availableAt })
    await prisma.slackDelivery.update({
      where: { key: first },
      data: { leaseId: 'dead-worker', leaseUntil: availableAt, createdAt: availableAt },
    })
    const pending = await prisma.slackDelivery.findUniqueOrThrow({ where: { key: first } })
    assert.ok(pending.body && !pending.body.includes('private fixture text'))

    let release
    const hold = new Promise((resolve) => {
      release = resolve
    })
    let claimed
    const entered = new Promise((resolve) => {
      claimed = resolve
    })
    const firstWorker = processSlackDelivery(async (_kind, body) => {
      seen.push(body.prompt)
      claimed()
      await hold
    })
    await entered
    try {
      assert.equal(await processSlackDelivery(async () => assert.fail('Concurrent worker claimed the same thread')), false)
    } finally {
      release()
      await firstWorker
    }
    assert.equal(
      await processSlackDelivery(async (_kind, body) => {
        seen.push(body.prompt)
      }),
      true,
    )
    assert.deepEqual(seen, ['private fixture text', 'next'])
    assert.equal((await prisma.slackDelivery.findUniqueOrThrow({ where: { key: first } })).body, null)
  } finally {
    await prisma.slackDelivery.deleteMany({ where: { scope } })
  }
}
