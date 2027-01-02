/* Variables as the lines of a .env file, to edit as text. */

export const toEnvFile = (vars: Record<string, string>) =>
  Object.entries(vars)
    .map(
      ([name, value]) =>
        `${name}=${/^[\w./:@%+,=-]*$/.test(value) ? value : `"${value.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`}`,
    )
    .join('\n')

const LINE = /^[ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*(?:"((?:[^"\\]|\\[\s\S])*)"|'([^']*)'|([^\n]*))/
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t' }

/** Throws on a line that isn't a variable: saving would lose it. */
export const fromEnvFile = (text: string) => {
  const vars: Record<string, string> = {}
  let rest = text.replace(/\r\n/g, '\n')
  let line = 1
  while (rest) {
    const match = LINE.exec(rest)
    const end = rest.indexOf('\n')
    const first = end === -1 ? rest : rest.slice(0, end)
    let used = first.length
    if (match) {
      const [all, name, double, single, bare] = match
      vars[name!] =
        double !== undefined
          ? double.replace(/\\([\s\S])/g, (_all, c: string) => ESCAPES[c] ?? c)
          : (single ?? bare!.replace(/(?:^|\s)#.*$/, '').trim())
      used = all.length
      const after = rest.slice(used).split('\n')[0]!
      if (after.trim() && !after.trim().startsWith('#')) throw new Error(`Line ${line} has something after the value.`)
      used += after.length
    } else if (first.trim() && !first.trim().startsWith('#')) throw new Error(`Line ${line} isn’t NAME=value.`)
    line += rest.slice(0, used + 1).split('\n').length - 1
    rest = rest.slice(used + 1)
  }
  return vars
}
