/*
 * The daemon runs on Bun; its tests run under Node. Some modules read Bun's
 * globals when they're imported (tool-bridge.ts reads Bun.main), so this
 * stands them in before any driver is imported. A test that needs Bun.spawn
 * replaces it with a fake child process.
 */
export const stubBun = () => {
  ;(globalThis as { Bun?: unknown }).Bun = {
    sleep: async (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    main: '/daemon/src/main.ts',
    which: () => undefined,
    spawn: () => {
      throw new Error('Bun.spawn is not stubbed in this test.')
    },
  }
}

stubBun()
