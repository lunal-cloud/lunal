import { Prisma, type Task } from '../generated/prisma/client.js'
import { prisma } from '../lib/prisma.js'
import { toTaskSummary } from './task-service.js'

/*
 * Searching a user's threads (tasks): their titles, and what was said in them
 * (the user's prompts and the agent's answers). Every word typed must appear,
 * in any order and case. A thread found by its title lists first; one found
 * only by a message shows that message, the best matching one, as a snippet.
 */

/** Longer queries are cut to this. */
export const SEARCH_QUERY_MAX = 200
const MAX_WORDS = 8
/** The newest matching messages read: a common word stops here instead of reading every message. */
const MESSAGE_HIT_LIMIT = 1000
const SNIPPET_LENGTH = 160

export interface SearchMatch {
  messageId: string
  chatId: string
  source: 'user' | 'agent'
  snippet: string
  /** How many of the thread's messages (of the newest read) match. */
  hits: number
}

export interface SearchResult {
  task: ReturnType<typeof toTaskSummary>
  /** The message it was found by; null when its title matched. */
  match: SearchMatch | null
}

const wordsOf = (query: string) =>
  [...new Set(query.slice(0, SEARCH_QUERY_MAX).toLowerCase().split(/\s+/).filter(Boolean))].slice(0, MAX_WORDS)

const escapeLike = (word: string) => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const WORD_CHAR = /[\p{L}\p{N}_]/u

/**
 * How well a text matches: each word scores 3 as a whole word, 2 at the start of one, 1 inside one,
 * and the weakest word counts; 1 more when the words come together as typed.
 */
export const quality = (text: string, words: string[], phrase: string) => {
  const lower = text.toLowerCase()
  let score = 3
  for (const word of words) {
    let best = 0
    for (let at = lower.indexOf(word); at !== -1 && best < 3; at = lower.indexOf(word, at + 1)) {
      const starts = at === 0 || !WORD_CHAR.test(lower[at - 1]!)
      const ends = at + word.length >= lower.length || !WORD_CHAR.test(lower[at + word.length]!)
      best = Math.max(best, starts && ends ? 3 : starts ? 2 : 1)
    }
    score = Math.min(score, best)
  }
  if (words.length > 1 && new RegExp(escapeRegExp(phrase).replace(/\s+/g, '\\s+')).test(lower)) score += 1
  return score
}

/** The part of a message around its first match, on one line. */
const snippetOf = (text: string, words: string[]) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  const lower = flat.toLowerCase()
  const at = Math.max(0, Math.min(...words.map((word) => lower.indexOf(word)).filter((index) => index >= 0)))
  if (flat.length <= SNIPPET_LENGTH) return flat
  // A little before the match, so it reads in context.
  let start = Math.max(0, at - 40)
  if (start > 0) {
    const space = flat.indexOf(' ', start)
    if (space !== -1 && space < at) start = space + 1
  }
  const end = Math.min(flat.length, start + SNIPPET_LENGTH)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

const newestFirst = (a: Date, b: Date) => b.getTime() - a.getTime()

export const searchTasks = async (userId: string, query: string, limit: number): Promise<SearchResult[]> => {
  const words = wordsOf(query)
  if (!words.length) return []
  const phrase = query.trim().toLowerCase()
  const every = (column: Prisma.Sql) =>
    Prisma.join(
      words.map((word) => Prisma.sql`${column} ILIKE ${escapeLike(word)} ESCAPE '\\'`),
      ' AND ',
    )

  const [titled, messages] = await Promise.all([
    prisma.$queryRaw<Task[]>`
      SELECT * FROM "Task"
      WHERE "userId" = ${userId} AND ${every(Prisma.sql`"title"`)}
      ORDER BY "updatedAt" DESC
      LIMIT ${limit}`,
    prisma.$queryRaw<{ id: string; taskId: string; chatId: string; role: 'USER' | 'AGENT'; content: string; createdAt: Date }[]>`
      SELECT m."id", m."taskId", m."chatId", m."role", m."content", m."createdAt"
      FROM "TaskMessage" m JOIN "Task" t ON t."id" = m."taskId"
      WHERE t."userId" = ${userId} AND ${every(Prisma.sql`m."content"`)}
      ORDER BY m."createdAt" DESC
      LIMIT ${MESSAGE_HIT_LIMIT}`,
  ])

  // Each thread's best matching message (the newest of the best), and how many matched.
  const best = new Map<string, { message: (typeof messages)[number]; score: number; hits: number }>()
  for (const message of messages) {
    const score = quality(message.content, words, phrase)
    const seen = best.get(message.taskId)
    if (!seen) best.set(message.taskId, { message, score, hits: 1 })
    else {
      seen.hits += 1
      if (score > seen.score) Object.assign(seen, { message, score })
    }
  }

  const titleIds = new Set(titled.map((task) => task.id))
  const others = [...best.entries()].filter(([taskId]) => !titleIds.has(taskId))
  const otherTasks = others.length ? await prisma.task.findMany({ where: { userId, id: { in: others.map(([taskId]) => taskId) } } }) : []
  const taskById = new Map(otherTasks.map((task) => [task.id, task]))

  const byTitle = titled
    .map((task) => ({ task, score: quality(task.title, words, phrase) }))
    .sort((a, b) => b.score - a.score || newestFirst(a.task.updatedAt, b.task.updatedAt))
    .map(({ task }): SearchResult => ({ task: toTaskSummary(task), match: null }))
  const byMessage = others
    .flatMap(([taskId, found]) => {
      const task = taskById.get(taskId)
      return task ? [{ task, ...found }] : []
    })
    .sort((a, b) => b.score - a.score || newestFirst(a.message.createdAt, b.message.createdAt))
    .map(({ task, message, hits }): SearchResult => ({
      task: toTaskSummary(task),
      match: {
        messageId: message.id,
        chatId: message.chatId,
        source: message.role === 'USER' ? 'user' : 'agent',
        snippet: snippetOf(message.content, words),
        hits,
      },
    }))
  return [...byTitle, ...byMessage].slice(0, limit)
}
