import { queryOptions, useQuery, type QueryClient } from '@tanstack/react-query'
import { confirm } from '@/components/ui/ConfirmDialog'
import { taskChangesQuery, taskFileQuery } from '@/hooks/useTasks'
import { apiErrorMessage } from '@/lib/apiError'
import { desktop, type Editor } from '@/lib/desktop'
import { toast } from '@/lib/toast'

/** The desktop app opens files in an editor on the computer. Until one is picked, it's the first one found. */

const editorsQuery = queryOptions({
  queryKey: ['local-editors'],
  queryFn: async () => {
    const { editors, chosen } = (await desktop?.editors()) ?? { editors: [], chosen: null }
    return { editors, current: editors.find(({ id }) => id === chosen) ?? editors[0] ?? null }
  },
  staleTime: 60_000,
})

/** The editors on this computer, and the one files open in. */
export const useEditors = (): { editors: Editor[]; current: Editor | null } =>
  useQuery({ ...editorsQuery, enabled: !!desktop }).data ?? { editors: [], current: null }

/** Files open in this one from now on. */
export const chooseEditor = async (queryClient: QueryClient, id: string) => {
  desktop?.chooseEditor(id)
  await queryClient.invalidateQueries(editorsQuery)
}

/** Another app, from the Applications folder. Whether one was picked. */
export const browseForEditor = async (queryClient: QueryClient) => {
  const id = await desktop?.browseForEditor()
  if (id) await chooseEditor(queryClient, id)
  return !!id
}

/** More than this at once would bury the editor in tabs. */
const MAX_FILES = 20

/** Opens a task's files in the editor. What's saved there comes back through FileSync. */
export const openInEditor = async (queryClient: QueryClient, taskId: string, paths: string[], line?: number) => {
  if (!desktop || !paths.length) return
  const what = paths.length === 1 ? paths[0]!.split('/').pop()! : 'the files'
  try {
    const [{ current }, ...read] = await Promise.all([
      queryClient.fetchQuery(editorsQuery),
      ...paths.slice(0, MAX_FILES).map((path) => queryClient.fetchQuery({ ...taskFileQuery(taskId, path), staleTime: 0 })),
    ])
    // Pictures and other binaries aren't an editor's.
    const files = read.flatMap(({ path, content, tooLarge }) => (content === null || tooLarge ? [] : [{ path, content }]))
    if (!files.length) return void toast.error(`Couldn’t open ${what} in an editor`, { description: 'Too large, or not text.' })
    const kept = await desktop.keptFiles({ taskId, files })
    const replaceKept =
      kept.length > 0 &&
      (await confirm({
        title: kept.length === 1 ? `You kept your own ${kept[0]!.split('/').pop()}` : `You kept your own version of ${kept.length} files`,
        description: `${kept.length === 1 ? 'It has' : 'They have'} changes you saved in your editor that aren’t in the task. Opening the task’s version drops them.`,
        confirmLabel: 'Open the task’s',
        cancelLabel: 'Open mine',
        wait: true,
      }))
    if (!current || !(await desktop.openFiles({ taskId, files, line, editor: current.id, replaceKept })))
      return void toast.error(`Couldn’t open ${what}`, { description: 'Try another editor.' })
    if (paths.length > MAX_FILES) toast.info(`Opened the first ${MAX_FILES} of ${paths.length} changed files`)
  } catch (error) {
    toast.error(`Couldn’t open ${what}`, { description: apiErrorMessage(error) })
  }
}

/** Opens every file changed since the last commit. */
export const openChangesInEditor = async (queryClient: QueryClient, taskId: string) => {
  try {
    const { changed } = await queryClient.fetchQuery({ ...taskChangesQuery(taskId), staleTime: 0 })
    const paths = changed.filter(({ status }) => !status.includes('D')).map(({ path }) => path)
    if (!paths.length) return void toast.info('No changed files to open')
    await openInEditor(queryClient, taskId, paths)
  } catch (error) {
    toast.error('Couldn’t open the changed files', { description: apiErrorMessage(error) })
  }
}
