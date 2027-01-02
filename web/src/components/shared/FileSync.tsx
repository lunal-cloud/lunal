import { useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useEffect } from 'react'
import { confirm } from '@/components/ui/ConfirmDialog'
import { taskFilesKey, type FileContent, type Task } from '@/hooks/useTasks'
import api from '@/lib/api'
import { apiErrorCode, apiErrorMessage } from '@/lib/apiError'
import type { Desktop, SavedFile } from '@/lib/desktop'
import { toast } from '@/lib/toast'
import { isWaking } from '@/lib/waking'

const RETRY_MS = 5000

/** The agent is at work, and files can't be saved until it's done. */
class AgentWorking extends Error {}
const isAgentWorking = (error: unknown) => error instanceof AgentWorking || apiErrorCode(error) === 'task_running'

const hashOf = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')

/** Worth another try by itself: the agent is working, the sandbox is waking, or core can't be reached. */
const passes = (error: unknown) =>
  isAgentWorking(error) || isWaking(error) || (isAxiosError(error) && (error.response?.status ?? 500) >= 500)

/**
 * Puts what the user's editor saves into the task (the desktop app: see
 * desktop/src/files.ts). If the file changed in the task meanwhile, usually by
 * the agent, it asks before replacing it.
 */
export default function FileSync({ desktop }: { desktop: Desktop }) {
  const queryClient = useQueryClient()

  useEffect(() => {
    /** Copies being saved. One saved again meanwhile is handed over again once it's settled. */
    const busy = new Set<string>()
    /** Copies the user has been told are waiting. */
    const waiting = new Set<string>()
    const timers = new Map<string, ReturnType<typeof setTimeout>>()

    const save = async ({ key, taskId, path, content, base }: SavedFile) => {
      const name = path.split('/').pop()!
      /** The task's version: null when it's deleted, undefined when it isn't text any more. */
      const read = () =>
        api.get(`/tasks/${taskId}/files/content`, { params: { path } }).then(
          ({ data }) => (data.data as FileContent).content ?? undefined,
          async (error: unknown) => {
            if (!isAxiosError(error) || error.response?.status !== 404) throw error
            // The file is gone, or the whole task: this throws for the task.
            await api.get(`/tasks/${taskId}`)
            return null
          },
        )
      let current = await read()
      while (current !== content && (typeof current !== 'string' || (await hashOf(current)) !== base)) {
        // Asked once the agent is done: until then the file can't be saved, and may change again.
        const task = (await api.get(`/tasks/${taskId}`)).data.data as Task
        if (task.status === 'RUNNING') throw new AgentWorking()
        const replace = await confirm({
          title: current === null ? `${name} was deleted in the task` : `${name} also changed in the task`,
          description:
            current === null
              ? 'You saved it in your editor since. Put it back with your changes?'
              : 'You saved it in your editor since. Replacing it drops the changes made in the task, such as the agent’s.',
          confirmLabel: current === null ? 'Put it back' : 'Replace with mine',
          cancelLabel: current === null ? 'Leave it deleted' : 'Keep the task’s',
          danger: current !== null,
          wait: true,
        })
        if (!replace) {
          desktop.settleFile(key, content, 'kept')
          toast.info(`Kept the task’s ${name}`, { description: 'Your version stays on this computer.' })
          return
        }
        // The question can wait for hours: the answer is only about the version it was asked for.
        const asked = current
        current = await read()
        if (current === asked) break
      }
      if (current !== content) await api.put(`/tasks/${taskId}/files/content`, { path, content }, { timeout: 60_000 })
      desktop.settleFile(key, content, 'saved')
      void queryClient.invalidateQueries({ queryKey: taskFilesKey(taskId) })
      toast.success('Saved to the task', { description: path })
    }

    const stop = desktop.onFileSaved(async (file) => {
      const { key, path } = file
      if (busy.has(key)) return
      clearTimeout(timers.get(key))
      busy.add(key)
      try {
        await save(file)
        waiting.delete(key)
      } catch (error) {
        const name = path.split('/').pop()
        if (passes(error)) {
          timers.set(
            key,
            setTimeout(() => desktop.recheckFile(key), RETRY_MS),
          )
          if (!waiting.has(key))
            toast.info(`${name} will be saved soon`, {
              description: isAgentWorking(error) ? 'Once the agent is done.' : 'Once the task can be reached.',
            })
          waiting.add(key)
        } else {
          // The task was deleted: nowhere to save to. Anything else is tried again at the next save or launch.
          if (isAxiosError(error) && error.response?.status === 404) desktop.settleFile(key, file.content, 'kept')
          toast.error(`Couldn’t save ${name} to the task`, { description: apiErrorMessage(error) })
        }
      } finally {
        busy.delete(key)
      }
    })
    return () => {
      stop()
      for (const timer of timers.values()) clearTimeout(timer)
    }
  }, [desktop, queryClient])

  return null
}
