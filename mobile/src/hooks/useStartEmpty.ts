import { type Environment, useEmptyProject } from '@/hooks/useEnvironments'
import { apiErrorMessage } from '@/lib/api'
import { haptics, notify } from '@/lib/feedback'

/** Starting without a repo: gives the empty project's environment, made if there's none. Says so if it can't. */
export const useStartEmpty = () => {
  const { none, pending, open } = useEmptyProject()
  return {
    none,
    pending,
    start: async (): Promise<Environment | undefined> => {
      try {
        return await open()
      } catch (error) {
        haptics.error()
        notify("Couldn't set up an empty project", apiErrorMessage(error))
      }
    },
  }
}
