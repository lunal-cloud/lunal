import { z } from 'zod'
import type { Prisma, TaskLayout } from '../generated/prisma/client.js'
import { notFoundError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'

/*
 * What a task's page has open: its view, files, browser pages, terminals and
 * sidebar. Kept here so the task opens the same way after a refresh, in a new
 * tab or on another device. In its own table: saving it isn't activity on the
 * task, which orders the sidebar. The web app's side is web/src/lib/taskLayout.ts.
 */

const PANEL_TOOLS = ['files', 'search', 'changes', 'editor', 'browser', 'desktop', 'terminal'] as const

export const layoutState = z.object({
  view: z.enum(['chat', 'editor', 'browser', 'desktop']),
  chatId: z.string().max(100).nullable(),
  files: z.array(z.object({ target: z.string().min(1).max(1100), preview: z.boolean() })).max(50),
  activeFile: z.string().max(1100).nullable(),
  pages: z
    .array(
      z.object({
        id: z.string().min(1).max(100),
        label: z.string().max(200),
        icon: z.string().max(2000).nullable(),
        /** Null for a new tab with nothing open yet. */
        address: z.string().max(2000).nullable(),
      }),
    )
    .max(20),
  activePage: z.string().max(100).nullable(),
  terminals: z
    .object({
      tabs: z
        .array(z.object({ id: z.number().int().min(1), number: z.number().int().min(1), sid: z.uuid() }))
        .min(1)
        .max(10),
      activeId: z.number().int(),
    })
    .nullable(),
  desktop: z.boolean(),
  sidebar: z.object({ open: z.boolean(), tab: z.enum(['files', 'search', 'changes', 'terminal']) }),
  /** The right panel and its tabs. Not sent by pages from before it had them. */
  panel: z
    .object({ open: z.boolean(), tool: z.enum(PANEL_TOOLS).nullable(), tabs: z.array(z.enum(PANEL_TOOLS)).max(PANEL_TOOLS.length) })
    .optional(),
})

export const toLayoutDto = (layout: TaskLayout | null | undefined) =>
  layout ? { savedAt: layout.savedAt.getTime(), state: layout.state } : null

/** Saves the page's layout. The newest save wins, whichever device it's from. */
export const saveTaskLayout = async (userId: string, taskId: string, state: z.infer<typeof layoutState>) => {
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, select: { id: true } })
  if (!task) throw notFoundError('Task not found.')
  const saved = { state: state as Prisma.InputJsonValue, savedAt: new Date() }
  await prisma.taskLayout.upsert({ where: { taskId }, create: { taskId, ...saved }, update: saved })
  return { savedAt: saved.savedAt.getTime() }
}
