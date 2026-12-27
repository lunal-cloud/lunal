import { expect, test, vi } from 'vitest'
import { configuredNpmPrefix } from '../src/npm-config.ts'

// Exercise Windows path handling on the Linux test runner.
vi.mock('node:path', async (original) => {
  const path = await original<typeof import('node:path')>()
  return { ...path, ...path.win32 }
})
vi.mock('../src/windows.ts', async (original) => {
  const windows = await original<typeof import('../src/windows.ts')>()
  return { ...windows, WINDOWS: true, nativePath: (path: string) => windows.fromDrive(path) ?? path }
})

test.each(['/c/Users/dev/tools', 'C:\\Users\\dev\\tools', '~/tools', '~\\tools'])(
  'normalizes npm prefix %s before using it for a Windows SDK or PATH',
  async (prefix) => {
    const env = { USERPROFILE: 'C:\\Users\\dev', NPM_CONFIG_PREFIX: prefix }
    expect((await configuredNpmPrefix(env)).prefix).toBe('C:\\Users\\dev\\tools')
  },
)
