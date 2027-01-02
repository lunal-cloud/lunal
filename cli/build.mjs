import { chmod, readFile, rm } from 'node:fs/promises'
import { build, context } from 'esbuild'

/*
 * One file to start with and one for each part it loads when it needs it, with
 * everything they use inside: `npx lunal-cli` has nothing else to download, and
 * `lunal` reads two small files to open.
 */
const options = {
  entryPoints: ['src/main.ts'],
  outdir: 'dist',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  minifySyntax: true,
  minifyWhitespace: true,
  chunkNames: 'chunks/[name]-[hash]',
  // cross-spawn is CommonJS and asks for Node's own modules with require().
  banner: { js: "import{createRequire as __r}from'node:module';const require=__r(import.meta.url);" },
  define: { VERSION: JSON.stringify(JSON.parse(await readFile('package.json', 'utf8')).version) },
  logLevel: 'info',
}

await rm('dist', { recursive: true, force: true })
if (process.argv.includes('--watch')) await (await context(options)).watch()
else {
  await build(options)
  await chmod('dist/main.js', 0o755)
}
