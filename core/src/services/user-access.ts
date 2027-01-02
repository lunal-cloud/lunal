import { prisma } from '../lib/prisma.js'
import { forgetPreviews } from './preview-gateway.js'
import { ACTIVE_STATUSES } from './sandbox-service.js'
import { revokeSandboxTokens } from './sandbox-tokens.js'
import { stopChat } from './task-service.js'
import { endUserTerminals } from './terminal-service.js'

/**
 * Ends what a blocked user already has open. The API turns them away by
 * itself, but what runs in their sandboxes, and the links to those, don't sign
 * in again: their agents stop, their terminals close, and every token their
 * sandboxes hold stops working, which drops the daemons and with them open
 * previews and desktops. New ones are refused where they're asked for
 * (preview-gateway.ts, sandbox-git.ts). Nothing is deleted: a block can be
 * lifted, and the sandboxes pause or are cleaned up as they would unused.
 */
export const endUserAccess = async (userId: string) => {
  const chats = await prisma.taskChat.findMany({ where: { status: 'RUNNING', task: { userId } }, select: { id: true, taskId: true } })
  // First: an agent at work would have its daemon started again.
  await Promise.all(
    chats.map((chat) =>
      stopChat(userId, chat.taskId, chat.id).catch((error: unknown) =>
        console.warn('[block] agent not stopped', chat.id, error instanceof Error ? error.message : error),
      ),
    ),
  )
  endUserTerminals(userId, 'This account has been blocked.')

  const sandboxes = await prisma.sandbox.findMany({ where: { userId, status: { in: [...ACTIVE_STATUSES] } }, select: { id: true } })
  await Promise.all(
    sandboxes.map(async ({ id }) => {
      await revokeSandboxTokens(id)
      forgetPreviews(id)
    }),
  )
}
