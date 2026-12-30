import { json, Router } from 'express'
import { z } from 'zod'
import { requireAuth } from '../middleware/auth.js'
import { ENVIRONMENT_LIMIT } from '../middleware/body-limit.js'
import { saveNewEnvironment } from '../services/environment-snapshots.js'
import { BRANCH_PATTERN, REPO_PATTERN } from '../services/github-service.js'
import {
  createEnvironment,
  deleteEnvironment,
  ENV_VAR_NAME,
  splitRepoEnvKey,
  splitRepoFolderKey,
  environmentVars,
  repoEnvironmentVars,
  getEnvironment,
  listEnvironments,
  toEnvironmentDto,
  updateEnvironment,
  MAX_REPOS,
} from '../services/environment-service.js'

export const environmentsRouter = Router()
environmentsRouter.use(requireAuth)
// Large config bodies are parsed after auth, without gzip inflation.
const configJson = json({ limit: ENVIRONMENT_LIMIT, inflate: false })

const idParam = z.object({ id: z.string().min(1).max(64) })
const script = z.string().max(50_000)
const envVarName = z.string().regex(ENV_VAR_NAME, 'Invalid variable name.').max(128)
const repoKey = (valid: (key: string) => boolean, message: string) => z.string().max(512).refine(valid, message)
const fields = {
  name: z.string().trim().max(80),
  /** None: tasks start in an empty project. */
  repos: z
    .array(
      z.object({
        fullName: z.string().regex(REPO_PATTERN, 'Use the owner/name form.'),
        baseBranch: z.string().regex(BRANCH_PATTERN, 'Invalid branch name.').nullable(),
      }),
    )
    .max(MAX_REPOS, `Up to ${MAX_REPOS} repositories.`),
  setupScript: script,
  updateScript: script,
  startScript: script,
  newBranchPerTask: z.boolean(),
  startDuringSetup: z.boolean(),
  /** Each repo's own scripts: "owner/name" at its root, "owner/name#core" in that folder. */
  repoScripts: z
    .record(
      repoKey((key) => splitRepoFolderKey(key) !== null, 'Use owner/name, or owner/name#folder inside it.'),
      z.object({ setup: script.optional(), update: script.optional(), start: script.optional() }),
    )
    .refine((scripts) => Object.keys(scripts).length <= 100, 'Up to 100 repo script sets.'),
  /** null keeps a variable's saved value. */
  envVars: z
    .record(envVarName, z.string().max(32_000).nullable())
    .refine((vars) => Object.keys(vars).length <= 100, 'Up to 100 variables.'),
  /** Each repo's own variables, by "owner/name" (its root .env) or "owner/name#path/.env"; null keeps a saved value. */
  repoEnvVars: z
    .record(
      repoKey((key) => splitRepoEnvKey(key) !== null, 'Use owner/name, or owner/name#path/to/.env inside it.'),
      z.record(envVarName, z.string().max(32_000).nullable()),
    )
    .refine((byRepo) => Object.keys(byRepo).length <= 100, 'Up to 100 repo variable sets.')
    .refine((byRepo) => Object.values(byRepo).reduce((n, vars) => n + Object.keys(vars).length, 0) <= 200, 'Up to 200 repo variables.'),
}

environmentsRouter.get('/', async (req, res) => {
  res.json({ data: (await listEnvironments(req.user!.id)).map(toEnvironmentDto) })
})

environmentsRouter.post('/', configJson, async (req, res) => {
  const body = z
    .object({
      repos: fields.repos,
      name: fields.name.optional(),
      setupScript: fields.setupScript.optional(),
      updateScript: fields.updateScript.optional(),
      startScript: fields.startScript.optional(),
      newBranchPerTask: fields.newBranchPerTask.optional(),
      startDuringSetup: fields.startDuringSetup.optional(),
      repoScripts: fields.repoScripts.optional(),
      envVars: fields.envVars.optional(),
      repoEnvVars: fields.repoEnvVars.optional(),
    })
    .parse(req.body)
  const environment = await createEnvironment(req.user!.id, body)
  void saveNewEnvironment(environment).catch((error: unknown) => console.warn('[environment] not saved ahead', environment.id, error))
  res.status(201).json({ data: toEnvironmentDto(environment) })
})

environmentsRouter.get('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params)
  res.json({ data: toEnvironmentDto(await getEnvironment(req.user!.id, id)) })
})

/** Its variables with their values, for the owner to see and edit. Never cached. */
environmentsRouter.get('/:id/env-vars', async (req, res) => {
  const { id } = idParam.parse(req.params)
  res.set('Cache-Control', 'no-store')
  const environment = await getEnvironment(req.user!.id, id)
  res.json({ data: { shared: environmentVars(environment), repos: repoEnvironmentVars(environment) } })
})

environmentsRouter.patch('/:id', configJson, async (req, res) => {
  const { id } = idParam.parse(req.params)
  const body = z
    .object({
      repos: fields.repos.optional(),
      name: fields.name.optional(),
      setupScript: fields.setupScript.optional(),
      updateScript: fields.updateScript.optional(),
      startScript: fields.startScript.optional(),
      newBranchPerTask: fields.newBranchPerTask.optional(),
      startDuringSetup: fields.startDuringSetup.optional(),
      repoScripts: fields.repoScripts.optional(),
      envVars: fields.envVars.optional(),
      repoEnvVars: fields.repoEnvVars.optional(),
    })
    .parse(req.body)
  res.json({ data: toEnvironmentDto(await updateEnvironment(req.user!.id, id, body)) })
})

environmentsRouter.delete('/:id', async (req, res) => {
  const { id } = idParam.parse(req.params)
  await deleteEnvironment(req.user!.id, id)
  res.status(204).end()
})
