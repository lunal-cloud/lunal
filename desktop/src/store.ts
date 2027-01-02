import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app } from 'electron'

/**
 * A small JSON file in the app's data folder: read once, then kept in memory.
 * Writes happen off the main thread's way, one at a time, whole or not at all.
 */
export class Store<T extends object> {
  private value: T | null = null
  private writing: Promise<void> = Promise.resolve()
  private readonly name: string

  constructor(name: string) {
    this.name = name
  }

  private get path() {
    return join(app.getPath('userData'), this.name)
  }

  get(): Partial<T> {
    if (!this.value) {
      try {
        this.value = JSON.parse(readFileSync(this.path, 'utf8')) as T
      } catch {
        // First run, or unreadable: start fresh.
        this.value = {} as T
      }
    }
    return this.value
  }

  set(change: Partial<T>) {
    this.value = { ...(this.get() as T), ...change }
    return this.save()
  }

  remove(key: keyof T) {
    const rest = { ...(this.get() as T) }
    delete rest[key]
    this.value = rest
    return this.save()
  }

  private save() {
    const text = JSON.stringify(this.value)
    const path = this.path
    this.writing = this.writing
      .then(async () => {
        await mkdir(dirname(path), { recursive: true })
        await writeFile(`${path}.tmp`, text, { mode: 0o600 })
        await rename(`${path}.tmp`, path)
      })
      .catch((error: unknown) => console.error(`Couldn't save ${this.name}:`, error))
    return this.writing
  }

  /** Resolves once everything set so far is on disk. */
  saved() {
    return this.writing
  }
}
