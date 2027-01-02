import type { AgentEvent } from '@lunal/shared'
import { z } from 'zod'

/*
 * Agent events as they arrive from a sandbox. Whatever runs there can send
 * them, so none is folded into a run before it's checked here. Only what
 * folding and core rely on is checked: everything else an event carries is
 * passed on as it came.
 */

const text = z.string()
const items = z.array(z.looseObject({}))
const reason = z.string().nullish()

/** What each kind of step can't do without. */
const STEPS = {
  reply: { text },
  thought: { text },
  shell: { command: text, output: text },
  edit: { changes: z.array(z.looseObject({ path: text })) },
  read: { paths: z.array(text) },
  find: { scope: text, query: text },
  fetch: { url: text },
  todo: { items },
  delegate: { task: text, output: text },
  tool: { name: text, output: text },
  steer: { text, files: items.optional() },
} satisfies Record<Extract<AgentEvent, { type: 'step.open' }>['body']['kind'], z.ZodRawShape>

const kinds = Object.entries(STEPS) as [string, z.ZodRawShape][]
const opened = z.union(kinds.map(([kind, shape]) => z.looseObject({ kind: z.literal(kind), ...shape })))
const updated = z.union(kinds.map(([kind, shape]) => z.looseObject({ kind: z.literal(kind), ...z.object(shape).partial().shape })))

const request = z.union([
  z.looseObject({ id: text, kind: z.literal('permission'), action: text, summary: text }),
  z.looseObject({ id: text, kind: z.literal('choice'), question: text, options: z.array(z.looseObject({ id: text, label: text })) }),
  z.looseObject({ id: text, kind: z.literal('text'), question: text }),
])

const EVENTS = {
  'run.start': { agent: text },
  'run.session': { sessionId: text },
  'run.end': { result: z.enum(['done', 'failed', 'stopped']), error: reason },
  'step.open': { stepId: text, body: opened },
  'step.stream': { stepId: text, field: text, chunk: text },
  'step.update': { stepId: text, body: updated },
  'step.close': { stepId: text, state: z.enum(['ok', 'failed', 'refused']), error: reason },
  'request.open': { request },
  'request.close': { requestId: text },
  usage: { usage: z.looseObject({}) },
  limits: { limits: z.looseObject({ windows: z.array(z.looseObject({ id: text })) }) },
  models: { models: items },
  commands: { commands: items },
  notice: { level: text, text },
} satisfies Record<AgentEvent['type'], z.ZodRawShape>

const schemas = new Map(Object.entries(EVENTS).map(([type, shape]) => [type, z.looseObject({ runId: text, at: z.number(), ...shape })]))

const header = z.object({ seq: z.number().int(), event: z.looseObject({ runId: text, type: text }) })

/**
 * A numbered agent event from a sandbox. Null when it isn't one at all.
 * `event` alone is null for one that's malformed, or of a type this core
 * doesn't know: its number still counts, so the events after it aren't taken
 * for a gap.
 */
export const readAgentEvent = (data: unknown): { seq: number; runId: string; event: AgentEvent | null } | null => {
  const parsed = header.safeParse(data)
  if (!parsed.success) return null
  const { seq, event } = parsed.data
  const valid = schemas.get(event.type)?.safeParse(event).success === true
  return { seq, runId: event.runId, event: valid ? (event as unknown as AgentEvent) : null }
}
