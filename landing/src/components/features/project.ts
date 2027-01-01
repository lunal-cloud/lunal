// The small made-up project the feature scenes share: an expired coupon that
// still lowered the cart's total, and its fix. Each line starts with a mark,
// as in a diff: "+" added, "-" removed, " " unchanged.
import { colour } from '../../lib/colour'

const source: Record<string, string> = {
  'src/cart.ts': `
 import { isExpired, type Coupon } from './coupon'

 export interface Cart {
   subtotal: number
   coupon?: Coupon
 }

 export function total({ subtotal, coupon }: Cart) {
-  if (!coupon) return subtotal
+  if (!coupon || isExpired(coupon)) return subtotal
   return subtotal - coupon.amount
 }`,
  'src/coupon.ts': `
 export interface Coupon {
   code: string
   amount: number
   expires: string
 }
+
+// True once the expiry date is reached.
+export function isExpired(coupon: Coupon) {
+  return new Date(coupon.expires) < new Date()
+}`,
  'src/cart.test.ts': `
+import { expect, test } from 'vitest'
+import { total } from './cart'
+
+const coupon = { code: 'SAVE10', amount: 10 }
+
+test('ignores an expired coupon', () => {
+  const old = { ...coupon, expires: '2020-01-31' }
+  expect(total({ subtotal: 48, coupon: old })).toBe(48)
+})
+
+test('applies a live coupon', () => {
+  const live = { ...coupon, expires: '2099-01-31' }
+  expect(total({ subtotal: 48, coupon: live })).toBe(38)
+})`,
}
// The rest of the project, unchanged: only the editor shows it.
const rest: Record<string, string> = {
  'package.json': `
 {
   "name": "checkout-app",
   "type": "module",
   "scripts": {
     "dev": "vite --port 3000",
     "build": "tsc && vite build",
     "test": "vitest run"
   },
   "devDependencies": {
     "typescript": "^5.9.0",
     "vite": "^7.3.0",
     "vitest": "^4.0.0"
   }
 }`,
  'tsconfig.json': `
 {
   "compilerOptions": {
     "target": "ES2022",
     "module": "ESNext",
     "moduleResolution": "bundler",
     "strict": true,
     "noEmit": true
   },
   "include": ["src"]
 }`,
}

export interface Line {
  mark: string
  text: string
  html: string
  /** Its line number before and after, where it has one. */
  before?: number
  after?: number
}
export interface File {
  path: string
  name: string
  dir: string
  /** M changed, A new. */
  status: 'M' | 'A' | ''
  added: number
  removed: number
  lines: Line[]
}

/** The part of a changed line that differs from the line it replaces, marked. */
function markChange(text: string, other: string): string {
  let start = 0
  while (start < text.length && text[start] === other[start]) start++
  let end = 0
  while (end < Math.min(text.length, other.length) - start && text.at(-1 - end) === other.at(-1 - end)) end++
  const middle = text.slice(start, text.length - end)
  return colour(text.slice(0, start)) + (middle && `<b>${colour(middle)}</b>`) + colour(text.slice(text.length - end))
}

const parse = ([path, text]: [string, string]): File => {
  let before = 0
  let after = 0
  const lines = text
    .slice(1)
    .split('\n')
    .map((line): Line => {
      const mark = line[0] ?? ' '
      return {
        mark,
        text: line.slice(1),
        html: colour(line.slice(1)),
        before: mark === '+' ? undefined : ++before,
        after: mark === '-' ? undefined : ++after,
      }
    })
  lines.forEach((line, i) => {
    const next = lines[i + 1]
    if (line.mark !== '-' || next?.mark !== '+') return
    line.html = markChange(line.text, next.text)
    next.html = markChange(next.text, line.text)
  })
  const count = (mark: string) => lines.filter((line) => line.mark === mark).length
  const slash = path.lastIndexOf('/')
  return {
    path,
    name: path.slice(slash + 1),
    dir: slash < 0 ? '' : path.slice(0, slash),
    status: !count('+') ? '' : count(' ') ? 'M' : 'A',
    added: count('+'),
    removed: count('-'),
    lines,
  }
}

/** The three changed files. */
export const files = Object.entries(source).map(parse)
/** Every file in the project. */
export const allFiles = [...files, ...Object.entries(rest).map(parse)]

/** The file as it is now: no removed lines. */
export const current = (file: File) => file.lines.filter((line) => line.mark !== '-')

/** A file's changed lines with up to `around` lines on each side, and the diff's heading for them. */
export function hunk(file: File, around = 3) {
  const changed = file.lines.flatMap((line, i) => (line.mark === ' ' ? [] : [i]))
  const lines = file.lines.slice(Math.max(0, changed[0]! - around), changed.at(-1)! + around + 1)
  const span = (key: 'before' | 'after') => {
    const numbers = lines.flatMap((line) => line[key] ?? [])
    return `${numbers[0] ?? 0},${numbers.length}`
  }
  return { lines, heading: `@@ -${span('before')} +${span('after')} @@` }
}
