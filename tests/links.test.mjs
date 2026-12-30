import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
const code = await build({
  stdin: {
    contents: "export * from './src/links';export * from './src/copyNote';export * from './src/files'",
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'esm',
  write: false,
})
globalThis.window = {}
const { rewriteLinks, applyMove, noteTitle, notePath, relativePath, imageTemplate, planNote, copySource } =
  await import('data:text/javascript;base64,' + Buffer.from(code.outputFiles[0].contents).toString('base64'))
test('moves both ends, preserves formatting, code, title, query, anchor, BOM and CRLF', () => {
  assert.equal(
    rewriteLinks('[![图](图.png)](文.md)', '例.md', '例.md', '新/例.md'),
    '[![图](../图.png)](../文.md)',
  )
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
  assert.equal(noteTitle('资料/会议.记录.MARKDOWN'), '会议.记录')
  assert.equal(noteTitle('a/# 调研.mdown'), '# 调研')
  const folder = { list: async () => [{ path: 'a/已存在.mdown' }] }
  assert.equal(await notePath(folder, 'a', '已存在', 'a/原名.MDOWN'), 'a/已存在 2.MDOWN')
  assert.equal(await notePath(folder, 'a', '已存在', 'a/已存在.mdown'), 'a/已存在.mdown')
  assert.equal(await notePath(folder, 'a', '   ', 'a/原名.md'), 'a/未命名.md')
  assert.equal(await notePath({}, '', '新名', '/原名.MD'), '/新名.MD')
  assert.equal(await notePath({}, 'C:', '甲', 'C:/乙.md'), 'C:/甲.md')
  await assert.rejects(notePath(folder, 'a', '../目录'), /特殊符号/)
  await assert.rejects(notePath(folder, 'a', 'CON'), /保留名称/)
  assert.equal(
    await notePath({ list: async () => [{ path: 'a/未命名.md' }, { path: 'a/未命名 2.MD' }] }, 'a'),
    'a/未命名 3.md',
  )
  assert.equal(relativePath('/tmp/a/test.md', '../b.jpg'), '/tmp/b.jpg')
  assert.equal(relativePath('C:/a/test.md', '../b.jpg'), 'C:/b.jpg')
})

test('note copies only replace local image paths and preserve all surrounding Markdown', async () => {
  const original =
    [
      '\uFEFF---',
      'cover: ![](private.png)',
      '---',
      '# 图像📷',
      '![图](../图片/图%20%281%29.png?x=1#area "标题")',
      '<IMG width="403" alt="图" data-src="ignore.png" SRC=\'../图片/图 (1).png#part\'>',
      '[![链接内图片](../截图/图%20%281%29.png)](https://example.org)',
      '[photo]: <../图片/a & b.jpg> "图注"',
      '![说明][PHOTO] ![photo][]',
      '![简写]',
      '[简写]: logo.webp',
      '[普通](../图片/图%20%281%29.png)',
      '[普通引用]: unused.jpg',
      '![外链](https://example.org/a.png) <img src="data:image/png;base64,QQ==">',
      '`![](example.gif)`',
      '~~~md',
      '![代码](inside.jpg)',
      '~~~',
      '    ![](code.png)',
      '<!-- ![](hidden.jpeg) -->',
      '\\![转义](escape.png)',
    ].join('\r\n') + '\n'
  const note = imageTemplate(original, '文档/A.md')
  assert.deepEqual(note.images, ['图片/图 (1).png', '截图/图 (1).png', '图片/a & b.jpg', '文档/logo.webp'])
  const entries = {
    '': [{ path: '统一 附件', dir: true }],
    '统一 附件': [{ path: '统一 附件/图 (1).PNG', dir: false }],
  }
  const folder = { list: async (p) => entries[p] }
  const plan = await planNote(folder, '课件/复习', { anchor: 'workspace', path: '统一 附件' }, note)
  assert.deepEqual(plan.names, ['图 (1)-1.png', '图 (1)-2.png', 'a & b.jpg', 'logo.webp'])
  const prefix = '../../统一%20附件/'
  assert.equal(
    plan.text,
    original
      .replace('图](../图片/图%20%281%29.png', '图](' + prefix + '图%20%281%29-1.png')
      .replace('../图片/图 (1).png', prefix + '图%20%281%29-1.png')
      .replace('../截图/图%20%281%29.png', prefix + '图%20%281%29-2.png')
      .replace('../图片/a & b.jpg', prefix + 'a%20%26%20b.jpg')
      .replace('logo.webp', prefix + 'logo.webp'),
  )
  assert.equal(plan.id, note.id)
  assert.equal(plan.directory, '统一 附件')
})

test('image copy plans deduplicate, honor per-note settings and never create folders during planning', async () => {
  const text = '![](../media/风景.jpg) ![另](../media/风景.JPG) <img src=../media/风景.jpg width=120>'
  const note = imageTemplate(text, 'a/x.md', true)
  assert.equal(note.images.length, 1)
  const folder = {
    list: async (dir) => {
      assert.equal(dir, '目标')
      return []
    },
  }
  const plan = await planNote(folder, '目标', { anchor: 'note', path: 'assets/图' }, note)
  assert.equal(plan.directory, '目标/assets/图')
  assert.equal(
    plan.text,
    '![](assets/图/风景.jpg) ![另](assets/图/风景.jpg) <img src=assets/图/风景.jpg width=120>',
  )
  const root = await planNote(folder, '目标', { anchor: 'note', path: '' }, note)
  assert.equal(root.directory, '目标')
  assert.ok(root.text.includes('![](风景.jpg)'))
  const blocked = { list: async () => [{ path: '目标/assets', dir: false }] }
  await assert.rejects(planNote(blocked, '目标', { anchor: 'note', path: 'assets' }, note), /附件存放位置/)
  assert.equal(
    imageTemplate('![](https://example.org/图.png) ![](../outside.png) [图](file.png) `![](x.png)`', 'x.md'),
    undefined,
  )
  assert.deepEqual(await copySource({}, 'a.png'), { version: undefined })
  assert.equal(
    (await copySource({ read: async () => ({ kind: 'text', version: '1', content: text }) }, 'a/b.mdown'))
      .version,
    '1',
  )
})
