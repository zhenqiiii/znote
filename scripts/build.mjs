import { buildIcons } from './icons.mjs'
import * as esbuild from 'esbuild'
import { copyFile, mkdir, readdir, cp, writeFile, readFile, appendFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'

await buildIcons()
const serve = process.argv.includes('--serve')
await mkdir('dist', { recursive: true })
await copyFile('src/index.html', 'dist/index.html')
await copyFile('src/interactive.html', 'dist/interactive.html')
const options = {
  entryPoints: ['src/main.tsx'],
  outfile: 'dist/app.js',
  bundle: true,
  loader: { '.png': 'dataurl', '.woff2': 'dataurl' },
  plugins: [
    {
      name: 'offline-formula-fonts',
      setup(build) {
        build.onLoad({ filter: /katex\.css$/ }, async ({ path }) => ({
          contents: (await readFile(path, 'utf8')).replace(/format\("woff2"\),[^;]+;/g, 'format("woff2");'),
          resolveDir: dirname(path),
          loader: 'css',
        }))
      },
    },
  ],
  target: ['safari17', 'chrome119'],
  minify: !serve,
  legalComments: 'linked',
  define: { 'process.env.NODE_ENV': '"production"' },
}
// Keep the diagram library out of app.js. A self-contained frame also works
// with an opaque sandbox origin when macOS loads the app from file URLs.
const diagram = await esbuild.build({
  entryPoints: ['src/mermaidRenderer.ts'],
  target: options.target,
  bundle: true,
  minify: true,
  legalComments: 'inline',
  supported: { 'inline-script': false },
  write: false,
})
const frame = await readFile('src/mermaid.html', 'utf8')
await writeFile(
  'dist/mermaid.html',
  frame.replace('/* renderer */', () => diagram.outputFiles[0].text),
)

if (serve) {
  async function enumerate(dir = '') {
    const files = []
    for (const entry of await readdir(join('samples', dir), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      files.push(...(entry.isDirectory() ? await enumerate(path) : [path]))
    }
    return files
  }
  await cp('samples', 'dist/samples', { recursive: true })
  await writeFile('dist/samples.json', JSON.stringify(await enumerate()))
  const ctx = await esbuild.context(options)
  await ctx.watch()
  const { port } = await ctx.serve({
    host: '127.0.0.1',
    port: Number(process.env.PORT || 5173),
    servedir: 'dist',
  })
  console.log('Znote http://127.0.0.1:' + port)
} else {
  await esbuild.build(options)
}

// Ship the notices for the libraries bundled into the offline editor.
if (!serve) {
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
  const notices = []
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path || pkg.dev) continue
    const licenses = (await readdir(path)).filter((name) => /^(licen[cs]e|copying|notice)/i.test(name))
    for (const name of licenses) {
      notices.push(
        path.slice('node_modules/'.length) +
          ' ' +
          pkg.version +
          '\n' +
          (await readFile(join(path, name), 'utf8')),
      )
    }
  }
  await appendFile('dist/app.js.LEGAL.txt', '\n\n' + notices.join('\n\n'))
}
