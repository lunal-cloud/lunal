import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

/*
 * One test run for the whole repo: `pnpm test` from the root.
 *
 * Each package is a project, so its tests run with its own root and
 * environment. Tests live in each package's `test/` folder, outside `src`, so
 * no build (tsc, Vite, Bun's compile) ever ships them.
 *
 * `@lunal/shared` resolves to its source, so tests never need it built first.
 */
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const shared = here('./shared/src/index.ts')
const alias = { '@lunal/shared': shared }

export default defineConfig({
  test: {
    projects: [
      { resolve: { alias }, test: { name: 'shared', root: here('./shared'), environment: 'node' } },
      {
        resolve: { alias },
        test: {
          name: 'core',
          root: here('./core'),
          environment: 'node',
          setupFiles: ['./test/setup.ts'],
          // The standalone node:test file has an equivalent Vitest suite.
          exclude: ['**/node_modules/**', 'test/**/*.test.mjs'],
        },
      },
      { resolve: { alias }, test: { name: 'web', root: here('./web'), environment: 'node' } },
      { test: { name: 'desktop', root: here('./desktop'), environment: 'node' } },
      {
        resolve: { alias },
        test: {
          name: 'cli',
          root: here('./cli'),
          environment: 'node',
          exclude: ['**/node_modules/**', 'test/**/*.test.mjs'],
        },
      },
      // The contributor scripts in scripts/ (pnpm dev:setup, pnpm dev:doctor).
      { test: { name: 'scripts', root: here('./scripts'), environment: 'node' } },
      // The daemon runs on Bun. Its tests run here under Node, so they cover
      // modules that don't call Bun's own APIs (Bun.spawn, Bun.serve, ...).
      {
        resolve: { alias },
        test: {
          name: 'daemon',
          root: here('./daemon'),
          environment: 'node',
          exclude: ['**/node_modules/**', '**/*.bun.test.ts'],
        },
      },
    ],
  },
})
