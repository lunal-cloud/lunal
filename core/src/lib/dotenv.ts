const QUOTE_CANDIDATES = ["'", '"', '`'] as const

/**
 * Formats key/value pairs into `.env` content that round-trips cleanly
 * through `dotenv.parse`.
 */
export const toDotenv = (vars: Record<string, string>): string =>
  Object.entries(vars)
    .map(([name, value]) => {
      // Normalize Windows CRLF line endings to LF first.
      const normalized = value.replaceAll('\r\n', '\n')

      if (normalized === '') {
        return `${name}=\n`
      }

      // Plain values with no whitespace, `#`, or quote characters need no quotes.
      if (!/[\s#"'`]/.test(normalized)) {
        return `${name}=${normalized}\n`
      }

      // When a value contains a literal `\n` sequence, prefer `'` or `` ` ``
      // (which don't expand `\n` into newline bytes in dotenv) with real line breaks.
      if (normalized.includes('\\n')) {
        const quoteChar = (["'", '`', '"'] as const).find((q) => !normalized.includes(q)) ?? '"'
        return `${name}=${quoteChar}${normalized}${quoteChar}\n`
      }

      // Otherwise, encode real newlines and lone `\r` in double quotes so both
      // `dotenv.parse` and existing `sandbox-vars.test.ts` expectations match.
      if (normalized.includes('\n') || normalized.includes('\r')) {
        const escaped = normalized.replaceAll('\r', '\\r').replaceAll('\n', '\\n')
        return `${name}="${escaped}"\n`
      }

      const quoteChar = QUOTE_CANDIDATES.find((q) => !normalized.includes(q)) ?? '"'
      return `${name}=${quoteChar}${normalized}${quoteChar}\n`
    })
    .join('')
