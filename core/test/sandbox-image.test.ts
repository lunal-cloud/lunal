import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { checkCommand } from '../src/agents/install.js'
import { codex, cursor, opencode } from '../src/agents/more.js'

/*
 * The agents the sandbox image comes with must pass core's own check in a new
 * sandbox: the same packages, and a marker named as core looks for it. One
 * that doesn't is installed again before its first run, which nobody would notice.
 */

const dockerfile = readFileSync(new URL('../sandbox-image/Dockerfile', import.meta.url), 'utf8')
const layer = /npm install -g [^\n]*@openai\/codex[^\n]*\n(?:[^\n]*\\\n)*/.exec(dockerfile)![0]
const homes: string[] = []
afterEach(() => homes.splice(0).forEach((home) => rmSync(home, { recursive: true, force: true })))

it('installs the packages core would', () => {
  const packages = layer.split('\n')[0]!.replace('\\', '').trim().split(/\s+/)
  for (const { runtime } of [codex, opencode, cursor]) expect(packages).toContain((runtime.install as string).split(' ').at(-1))
})

it('leaves the markers that say they’re new', () => {
  const home = mkdtempSync(join(tmpdir(), 'lunal-image-'))
  homes.push(home)
  // The image's own loop, for this home folder, and stand-ins for what npm installs.
  const loop = /for home in [\s\S]*?done/.exec(layer)![0].replace(/\\\n/g, ' ').replace('/root /home/user', `'${home}'`)
  execFileSync('/bin/sh', ['-c', loop])
  const bin = join(home, 'bin')
  mkdirSync(join(home, 'lib/@cursor/sdk'), { recursive: true })
  mkdirSync(bin)
  writeFileSync(join(home, 'lib/@cursor/sdk/package.json'), '{}')
  for (const [name, body] of Object.entries({ codex: '', opencode: '', npm: `echo '${home}/lib'` })) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  for (const { runtime } of [codex, opencode, cursor]) {
    const check = () =>
      execFileSync('/bin/sh', ['-c', checkCommand(runtime, {})], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` }, encoding: 'utf8' })
    expect(check(), runtime.kind).toBe('')
  }
})
