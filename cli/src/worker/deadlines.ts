import { readFileSync, renameSync, writeFileSync } from 'node:fs'

/** When each container may stop (ms), kept in a file so it outlives the worker. */
export class Deadlines {
  private readonly at: Map<string, number>

  constructor(private readonly file: string) {
    this.at = new Map(Object.entries(this.read()))
  }

  private read(): Record<string, number> {
    try {
      const saved = JSON.parse(readFileSync(this.file, 'utf8')) as unknown
      if (typeof saved !== 'object' || saved === null) return {}
      return Object.fromEntries(Object.entries(saved).filter(([, at]) => typeof at === 'number'))
    } catch {
      // None yet, or unreadable: running containers get a new deadline (Runner.connected).
      return {}
    }
  }

  private save() {
    const next = `${this.file}.next`
    writeFileSync(next, JSON.stringify(Object.fromEntries(this.at)), { mode: 0o600 })
    renameSync(next, this.file)
  }

  get(name: string) {
    return this.at.get(name)
  }

  set(name: string, at: number) {
    this.at.set(name, at)
    this.save()
  }

  delete(name: string) {
    if (this.at.delete(name)) this.save()
  }

  due(now: number) {
    return [...this.at].filter(([, at]) => at <= now).map(([name]) => name)
  }
}
