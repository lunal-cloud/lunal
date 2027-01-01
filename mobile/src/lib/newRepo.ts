import { router } from 'expo-router'
import type { GithubRepo } from '@/hooks/useGithub'

/*
 * A new repo is made on a sheet of its own (app/new-repo.tsx), which hands it
 * back to the form it was opened from, as openText does with text.
 */
let created: ((repo: GithubRepo) => void) | null = null
export const openNewRepo = (onCreated: (repo: GithubRepo) => void) => {
  created = onCreated
  router.push('/new-repo')
}
export const newRepoCreated = (repo: GithubRepo) => created?.(repo)
