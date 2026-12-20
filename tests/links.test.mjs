import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
const code = await build({
  stdin: { contents: "export * from './src/links';export * from './src/files'", resolveDir: process.cwd() },
  bundle: true,
  format: 'esm',
  write: false,
})
globalThis.window = {}
const { rewriteLinks, applyMove, initialTitle, notePath, relativePath } = await import(
  'data:text/javascript;base64,' + Buffer.from(code.outputFiles[0].contents).toString('base64')
)
test('moves both ends, preserves formatting, code, title, query, anchor, BOM and CRLF', () => {
  const input =
    '\uFEFF---\r\ncover: ![](a.jpg)\r\n---\r\n# 文\r\n![图](a.jpg "x") [文](../归档/B.md#结果)\r\n<img alt="a.jpg" src=\'a.jpg?size=3\' width="100">\r\n[foo]: <图 1.png> "caption"\r\n'
  const next = rewriteLinks(input, '资料/示例.md', '资料/示例.md', '归档/示例.md')
  assert.equal(
    next,
    input
      .replace('(a.jpg "', '(../资料/a.jpg "')
      .replace('../归档/B.md', 'B.md')
      .replace('a.jpg?', '../资料/a.jpg?')
      .replace('<图 1.png>', '<../资料/图%201.png>'),
  )
  const safe =
    '`![](a.jpg)`\n~~~md\n![](a.jpg)\n~~~\n    ![](a.jpg)\n<!-- ![](a.jpg) -->\n[link](https://example.org/a.jpg) [local](#a)\n'
  assert.equal(rewriteLinks(safe, 'x.md', 'x.md', '文/x.md'), safe)
  assert.equal(
    rewriteLinks('![图](img/a%20b.png) [x](img2/a.png)\n<img src="img/图.jpg">', 'x.md', 'img', '新 图'),
    '![图](新%20图/a%20b.png) [x](img2/a.png)\n<img src="新%20图/图.jpg">',
  )
  assert.equal(
    rewriteLinks('![](pic.jpg) [x](../note.md#h)', 'a/z.md', 'a', 'b/c'),
    '![](pic.jpg) [x](../../note.md#h)',
  )
  assert.equal(
    rewriteLinks('[x](a(1).md)\n<img src=a.png>', 'z.md', 'a(1).md', 'b(2).md'),
    '[x](b%282%29.md)\n<img src=a.png>',
  )
})
test('stale plans abort before moving and failed writes undo earlier changes', async () => {
  const edits = ['a', 'b'].map((path) => ({ path, next: path, before: 'old', after: 'new', version: '1' }))
  let moved = false
  const files = { a: 'old', b: 'old' }
  const folder = {
    read: async (path) => ({ kind: 'text', version: files[path] === 'old' ? '1' : '2' }),
    write: async (p, s, v) => {
      if (p === 'b') throw Error('只读')
      assert.equal(v, files[p] === 'old' ? '1' : '2')
      files[p] = s
      return '2'
    },
  }
  const run = () =>
    applyMove(
      folder,
      edits,
      async () => {
        moved = true
      },
      async () => {
        moved = false
      },
    )
  await assert.rejects(run, /已撤销/)
  assert.deepEqual(files, { a: 'old', b: 'old' })
  files.b = 'external'
  await assert.rejects(run, /外部修改/)
  assert.equal(moved, false)
  assert.equal(files.b, 'external')
})
test('safe titles, numbering and standalone relative paths on both hosts', async () => {
  assert.equal(initialTitle('# 调研: 计划?\n正文'), '调研 计划')
  assert.equal(initialTitle('CON'), '_CON')
  assert.equal(
    await notePath({ list: async () => [{ path: 'a/未命名笔记.md' }, { path: 'a/未命名笔记 2.MD' }] }, 'a'),
    'a/未命名笔记 3.md',
  )
  assert.equal(relativePath('/tmp/a/test.md', '../b.jpg'), '/tmp/b.jpg')
  assert.equal(relativePath('C:/a/test.md', '../b.jpg'), 'C:/b.jpg')
})
