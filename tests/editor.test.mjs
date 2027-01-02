import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { readdir, readFile } from 'node:fs/promises'
import { Text } from '@codemirror/state'
import { marked } from 'marked'
import { count, sourceCount } from '../src/count.ts'
import { NoteLexer } from '../src/noteLexer.ts'

const apple = process.platform === 'darwin'
const labelKey = apple ? '⌘' : 'Ctrl+'
const selectAll = apple ? 'Meta+a' : 'Control+a'
let browser, origin, server
before(async () => {
  const files = new Map()
  for (const [file, mime] of [
    ['app.js', 'text/javascript'],
    ['app.css', 'text/css'],
    ['index.html', 'text/html'],
    ['interactive.html', 'text/html'],
    ['mermaid.html', 'text/html'],
  ]) {
    files.set('/' + file, [mime, await readFile('dist/' + file)])
  }
  const paths = []
  async function add(dir = '') {
    for (const item of await readdir('samples/' + dir, { withFileTypes: true })) {
      if (item.name.startsWith('.')) continue
      const path = dir + item.name
      if (item.isDirectory()) await add(path + '/')
      else {
        paths.push(path)
        files.set('/samples/' + path, ['application/octet-stream', await readFile('samples/' + path)])
      }
    }
  }
  await add()
  files.set('/samples.json', ['application/json', JSON.stringify(paths)])
  server = createServer((req, res) => {
    const file = files.get(decodeURI(req.url))
    if (!file) {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': file[0] })
    res.end(file[1])
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + server.address().port + '/index.html'
  browser = await chromium.launch({ channel: 'chrome', headless: true })
})
after(async () => {
  await browser?.close()
  server?.close()
})

async function setup(t) {
  const page = await browser.newPage({ viewport: { width: 1260, height: 780 }, locale: 'zh-CN' })
  const errors = []
  page.setDefaultTimeout(4500)
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.goto(origin)
  await page.locator('.paper h1').waitFor()
  const by = (name) => page.getByRole('button', { name, exact: true })
  const raw = async (file, content, preserveBOM = false) =>
    page.evaluate(
      async ({ file, content, preserveBOM }) => {
        const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('我的笔记')
        let folder = root
        const parts = file.split('/')
        const name = parts.pop()
        for (const path of parts) folder = await folder.getDirectoryHandle(path)
        const handle = await folder.getFileHandle(name)
        if (content != null) {
          const writer = await handle.createWritable()
          await writer.write(content)
          await writer.close()
        }
        const saved = await handle.getFile()
        return preserveBOM
          ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(await saved.arrayBuffer())
          : saved.text()
      },
      { file, content, preserveBOM },
    )
  const create = async (name) => {
    await by('新建笔记 (' + labelKey + 'N)').click()
    await page.locator('.current-crumb b', { hasText: '未命名' }).waitFor()
    await by('更多操作').click()
    await by('重命名').click()
    await page.locator('dialog input').fill(name)
    await by('确定').click()
    await page.locator('dialog').waitFor({ state: 'detached' })
    await page.locator('.ProseMirror').waitFor()
  }
  const save = async () => {
    await page.locator('.save-text').click()
    await page.locator('.save-text:has-text("已保存")').waitFor()
  }
  const source = page.locator('.cm-content')
  const editor = page.locator('.ProseMirror')
  return { page, by, raw, create, save, editor, source }
}

const travel = '旅行手记/京都散步计划.md'

async function openHtml(t, name, html, assets = {}) {
  const context = await setup(t)
  const { page, by } = context
  await page.evaluate(
    async (files) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('我的笔记')
      for (const [path, content] of Object.entries(files)) {
        const file = await dir.getFileHandle(path, { create: true })
        const writer = await file.createWritable()
        await writer.write(content)
        await writer.close()
      }
    },
    { ...assets, [name]: html },
  )
  await by('刷新目录').click()
  await page.locator('.root-files .file[title="' + name + '"]').click()
  const frame = page.frameLocator('iframe[title="HTML 静态预览"]')
  await frame.locator('body').waitFor({ state: 'attached' })
  return { ...context, frame }
}

test('HTML opens a static page, resolves relative styles and images, and preserves source bytes', async (t) => {
  const name = '教程.HTML'
  const html =
    '\uFEFF<!doctype html>\r\n<html lang="zh"><head><title>页面</title>' +
    '<link rel="stylesheet" href="样式.css?v=2"><style>h2{padding:13px}.sidebar{display:none}</style></head>' +
    '<body><h2>示例</h2><img src="旅行手记/京都秋色.jpg"><p>正文</p>' +
    '<script>document.querySelector("h2").textContent="意外执行"</script></body></html>'
  const { page, frame, by, raw, save } = await openHtml(t, name, html, {
    '样式.css': 'h2 {color:rgb(82, 60, 178)} p { background-image:url("./旅行手记/京都秋色.jpg") }',
  })
  const heading = frame.locator('h2')
  assert.equal(await heading.textContent(), '示例')
  assert.equal(await heading.evaluate((el) => getComputedStyle(el).color), 'rgb(82, 60, 178)')
  assert.equal(await heading.evaluate((el) => getComputedStyle(el).paddingTop), '13px')
  assert.ok(
    await frame.locator('img').evaluate(async (el) => {
      await el.decode()
      return el.naturalWidth > 0
    }),
  )
  assert.match(
    await frame.locator('p').evaluate((el) => getComputedStyle(el).backgroundImage),
    /data:image\/jpeg/,
  )
  assert.ok(await page.locator('.sidebar').isVisible())
  assert.equal(await page.locator('.ProseMirror,.note-title,.cm-editor').count(), 0)
  assert.equal(await raw(name, undefined, true), html)
  await by('HTML 源码').click()
  const editor = page.locator('.cm-content')
  await editor.click()
  await page.keyboard.press(selectAll)
  await page.keyboard.insertText('<h1>新内容</h1>\n<p>第二行</p>')
  await by('网页预览').click()
  assert.equal(await frame.locator('h1').textContent(), '新内容')
  await save()
  assert.equal(await raw(name, undefined, true), '\uFEFF<h1>新内容</h1>\r\n<p>第二行</p>')
  await page.reload()
  assert.equal(await frame.locator('h1').textContent(), '新内容')
})

test('HTML scripts only run on request, stay isolated, and reset after editing or reopening', async (t) => {
  const name = '交互.htm'
  const html =
    '<button onclick="this.textContent=add()">点击</button><p>静态</p>' +
    '<script src="logic.js"></script><script>document.querySelector("p").textContent="运行中"</script>'
  const { page, frame, by, raw } = await openHtml(t, name, html, {
    'logic.js': 'let clicks=0; function add(){return "计数 "+(++clicks)}',
  })
  const enable = page.getByRole('button', { name: /^开启交互/ })
  const live = page.frameLocator('iframe[title="HTML 交互预览"]').frameLocator('iframe[title="交互内容"]')
  await frame.locator('button').click()
  assert.equal(await frame.locator('button').textContent(), '点击')
  assert.equal(await frame.locator('p').textContent(), '静态')
  await enable.click()
  await live.getByText('运行中').waitFor()
  await live.locator('button').click()
  assert.equal(await live.locator('button').textContent(), '计数 1')
  assert.ok(
    await live.locator('p').evaluate(() => {
      try {
        return !window.top.document
      } catch {
        return true
      }
    }),
  )
  await by('关闭交互').click()
  assert.equal(await frame.locator('p').textContent(), '静态')
  assert.equal(await raw(name), html)
  await enable.click()
  await live.getByText('运行中').waitFor()
  await page.reload()
  assert.equal(await frame.locator('p').textContent(), '静态')
  await enable.click()
  await live.getByText('运行中').waitFor()
  await by('HTML 源码').click()
  await page.locator('.cm-content').click()
  await page.keyboard.press(selectAll)
  await page.keyboard.insertText('<h2>修改后</h2><script>document.body.textContent="已执行"</script>')
  await by('网页预览').click()
  assert.equal(await frame.locator('h2').textContent(), '修改后')
})

test('HTML refresh reads updated styles, keeps fragment links inside the page and searches source', async (t) => {
  const html =
    '<link rel="stylesheet" href="page.css"><a href="#end">末尾</a>' +
    '<div style="height:1800px"></div><p id="end">结论</p>'
  const { page, frame, by, raw } = await openHtml(t, '文档.html', html, { 'page.css': 'p{color:teal}' })
  const end = frame.locator('#end')
  await frame.getByText('末尾').click()
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
  assert.ok(await end.evaluate((el) => el.getBoundingClientRect().top < innerHeight))
  await raw('page.css', 'p{color:purple}')
  await by('刷新网页').click()
  assert.equal(await end.evaluate((el) => getComputedStyle(el).color), 'rgb(128, 0, 128)')
  await by('更多操作').click()
  await page.getByRole('button', { name: /文内查找/ }).click()
  await page.locator('.find input').first().waitFor()
  assert.match(await page.locator('.cm-content').textContent(), /结论/)
  await by('网页预览').click()
  assert.equal(await end.textContent(), '结论')
  assert.equal(await page.locator('.find').count(), 0)
})

test('HTML standalone files request only relative page assets and defer JavaScript until enabled', async (t) => {
  const { page } = await desktop(t)
  await page.evaluate(() => {
    const path = '/试读/独立.htm'
    window.testNotes = {
      [path]:
        '<link rel="stylesheet" href="styles/page.css">' +
        '<p>独立页面</p><img src="../外部.png"><img src="https://example.invalid/photo.jpg">' +
        '<script src="run.js"></script><script src="https://example.invalid/cdn.js"></script>',
    }
    const bridge = window.webkit.messageHandlers.znote
    const send = bridge.postMessage
    window.assets = []
    bridge.postMessage = async (req) => {
      if (req.action !== 'readHtmlAsset') return send(req)
      window.assets.push([req.path, req.name])
      return {
        kind: 'text',
        content: req.name.endsWith('css')
          ? 'p{color:teal}'
          : 'document.querySelector("p").textContent="交互已开启"',
        size: 100,
      }
    }
    window.dispatchEvent(new CustomEvent('znote:open', { detail: [path] }))
  })
  const frame = page.frameLocator('iframe[title="HTML 静态预览"]')
  assert.equal(await frame.locator('p').evaluate((el) => getComputedStyle(el).color), 'rgb(0, 128, 128)')
  assert.deepEqual(await page.evaluate(() => window.assets), [['/试读/独立.htm', 'styles/page.css']])
  await page.getByRole('button', { name: /^开启交互/ }).click()
  const live = page.frameLocator('iframe[title="HTML 交互预览"]').frameLocator('iframe[title="交互内容"]')
  await live.getByText('交互已开启').waitFor()
  assert.deepEqual(await page.evaluate(() => window.assets.map(([, name]) => name)), [
    'styles/page.css',
    'run.js',
    'styles/page.css',
  ])
})

test('long notes keep the same Markdown tokens, blank lines and offsets as a single parse', () => {
  const paragraph = '中文段落 **加粗** 和 [链接](notes.md)\n\n'
  const middle = [
    '# 章节\n\n> 引用\n\n第二段\n\n![图片](a.png)',
    '1. 第一项\n\n   说明\n\n2. 第二项\n\n小标题\n----',
    '段落\n\n    缩进代码\n\n正文\n\n| A | B |\n| - | - |\n| x | y |',
    '~~~md\n\n# 围栏内\n\n~~~',
    '<pre>代码\n\n不会拆开</pre>',
    '[引用][a]\n\n正文\n\n[a]: local.md',
  ]
  for (const block of middle) {
    const text = paragraph.repeat(80) + block + '\n\n\n' + paragraph.repeat(90)
    assert.deepEqual(new NoteLexer().lex(text), marked.lexer(text))
  }
})

test('incremental source counts match a full count after line splits, merges and replacements', () => {
  let text = Text.of(Array(400).fill('中文 ABC123 かな'))
  for (const [from, to, replacement] of [
    [3, 3, '测试\n'],
    [0, 12, ''],
    [50, 950, '新段\n新内容'],
  ]) {
    assert.equal(sourceCount(text), count(text.toString()))
    text = text.replace(from, to, Text.of(replacement.split('\n')))
  }
  assert.equal(sourceCount(text), count(text.toString()))
})

test('scrolling reuses the selection geometry and keeps the floating toolbar aligned', async (t) => {
  const { page, raw, editor } = await setup(t)
  await raw(travel, '# 滚动测试\n\n' + '选择这一段文字。\n\n'.repeat(120))
  await page.reload()
  await editor
    .locator('p')
    .nth(7)
    .dblclick({ position: { x: 20, y: 12 } })
  const bar = page.locator('.formats[data-open]')
  await bar.waitFor()
  const result = await bar.evaluate(async (bar) => {
    const frame = () => new Promise(requestAnimationFrame)
    await frame()
    await frame()
    const area = document.querySelector('.area.rich')
    const before = bar.getBoundingClientRect().top
    const read = Selection.prototype.toString
    let reads = 0
    Selection.prototype.toString = function () {
      reads++
      return read.call(this)
    }
    try {
      const start = area.scrollTop
      for (let i = 0; i < 10; i++) {
        area.scrollTop += 6
        await frame()
      }
      await frame()
      return { reads, delta: area.scrollTop - start, moved: before - bar.getBoundingClientRect().top }
    } finally {
      Selection.prototype.toString = read
    }
  })
  assert.equal(result.delta, 60)
  assert.ok(Math.abs(result.moved - result.delta) < 2)
  assert.ok(result.reads < 3)
  await page.locator('.area.rich').evaluate((el) => (el.scrollTop = 1800))
  await bar.waitFor({ state: 'hidden' })
  await page.locator('.area.rich').evaluate((el) => (el.scrollTop = 0))
  await bar.waitFor()
})

test('clicking after an outline jump or wheel scroll keeps the text under the pointer', async (t) => {
  const { page, raw, editor, by } = await setup(t)
  await raw(travel, '# 开头\n\n' + '上文。\n\n'.repeat(55) + '## 中间标题\n\n' + '下文段落。\n\n'.repeat(80))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await editor.locator('h1').click()
  await by('文档大纲').click()
  const entry = page.locator('.outline > button').last()
  await entry.click()

  // WebKit can reveal the old caret during focus even with preventScroll.
  await editor.evaluate((el) => {
    const focus = el.focus.bind(el)
    el.focus = (options) => {
      const previous = getSelection().focusNode?.parentElement
      focus(options)
      if (previous && el.contains(previous)) previous.scrollIntoView({ block: 'nearest' })
    }
  })
  async function editInPlace(target) {
    const { x, y, height } = await target.boundingBox()
    await page.mouse.click(x + 20, y + height / 2)
    assert.equal((await target.boundingBox()).y, y)
    assert.ok(await target.evaluate((el) => el.contains(getSelection().focusNode)))
    await page.keyboard.insertText('改')
    assert.match(await target.textContent(), /.+改.+/)
    assert.equal((await target.boundingBox()).y, y)
  }
  await editInPlace(editor.locator('h2'))
  await entry.focus()
  const paragraph = editor.locator('p').nth(80)
  const { x, y } = await page.locator('.area.rich').boundingBox()
  const line = y + 150
  await page.mouse.move(x + 80, line)
  await page.mouse.wheel(0, Math.round((await paragraph.boundingBox()).y - line))
  await page.waitForFunction(({ el, line }) => Math.abs(el.getBoundingClientRect().top - line) < 2, {
    el: await paragraph.elementHandle(),
    line,
  })
  await editInPlace(paragraph)
})

test('both page margins resolve to the visible table row without scrolling or editing other cells', async (t) => {
  const { page, raw, editor, save, by } = await setup(t)
  const rows = Array.from({ length: 85 }, (_, i) => '| 第' + i + '行左 | 第' + i + '行右 |')
  await raw(travel, '# 开头\n\n## 长表格\n\n| 左 | 右 |\n| --- | --- |\n' + rows.join('\n'))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await editor.locator('h1').click()
  await by('文档大纲').click()
  await page.locator('.outline > button').last().click()
  const row = editor.locator('tr').filter({ hasText: '第40行左' })
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const area = page.locator('.area.rich')
  const scroll = () => area.evaluate((el) => el.scrollTop)
  const before = await scroll()
  assert.ok(before > 1000)
  const { x, width } = await area.boundingBox()
  const { y, height } = await row.boundingBox()
  for (const [px, py, index] of [
    [x + 12, y + 3, 0],
    [x + width - 20, y + height - 3, 1],
  ]) {
    await page.mouse.click(px, py)
    assert.equal(await scroll(), before)
    assert.ok(
      await row
        .locator('td')
        .nth(index)
        .evaluate((el) => el.contains(getSelection().focusNode)),
    )
  }
  for (const [px, index, expected] of [
    [x + 12, 0, '改第40行左'],
    [x + width - 20, 1, '第40行右改'],
  ]) {
    await page.mouse.click(px, y + height / 2)
    assert.equal(await scroll(), before)
    const cell = row.locator('td').nth(index)
    assert.ok(await cell.evaluate((el) => el.contains(getSelection().focusNode)))
    await page.keyboard.insertText('改')
    assert.equal(await cell.textContent(), expected)
    assert.equal(await scroll(), before)
  }
  await save()
  await page.reload()
  await row.waitFor()
  assert.deepEqual(await row.locator('td').allTextContents(), ['改第40行左', '第40行右改'])
  assert.equal(await editor.locator('tr').first().textContent(), '左右')
  assert.equal(await editor.locator('h2').textContent(), '长表格')
})

test('side margins in a zoomed split keep both panes still and leave text selection usable', async (t) => {
  const { page, raw, editor, by } = await setup(t)
  const text = '# 开头\n\n' + '正文段落。\n\n'.repeat(75)
  await raw(travel, text)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await editor.waitFor()
  await by('放大').click()
  await page.locator('.root-files .file[title="旅行手记/行李清单.md"]').click({ button: 'right' })
  await by('在右侧分屏打开').click()
  const panes = page.locator('.area.rich')
  await panes.nth(1).waitFor()
  const left = panes.first()
  const line = left.locator('p').nth(32)
  await line.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const positions = () => panes.evaluateAll((els) => els.map((el) => el.scrollTop))
  const before = await positions()
  const { x, y, width, height } = await left.boundingBox()
  for (const px of [x + 14, x + width - 18]) {
    for (const py of [y + 3, y + height / 2, y + height - 3]) {
      await page.mouse.click(px, py)
      assert.deepEqual(await positions(), before)
    }
  }
  const box = await line.boundingBox()
  await page.mouse.click(x + 14, box.y + box.height / 2)
  await page.keyboard.down('Shift')
  await page.mouse.click(x + width - 18, box.y + box.height / 2)
  await page.keyboard.up('Shift')
  assert.equal(await page.evaluate(() => getSelection().toString()), '正文段落。')
  assert.deepEqual(await positions(), before)
  assert.equal(await raw(travel), text)
})

test('switching between reading and editing preserves the same heading and position inside a long list', async (t) => {
  const { page, raw, by, editor } = await setup(t)
  const sections = Array.from({ length: 90 }, (_, i) => '## 章节 ' + i + '\n\n内容。').join('\n\n')
  const list = Array.from({ length: 90 }, (_, i) => i + 1 + '. 项目 ' + i).join('\n')
  const text = sections + '\n\n' + list
  await raw(travel, text)
  await page.reload()
  await editor.waitFor()
  for (const [tag, index] of [
    ['h2', 50],
    ['li', 40],
  ]) {
    const target = page.locator('.area ' + tag).nth(index)
    const offset = () =>
      target.evaluate(
        (el) => el.getBoundingClientRect().top - el.closest('.area').getBoundingClientRect().top,
      )
    await target.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const top = await offset()
    for (const label of ['阅读预览', '退出阅读', '阅读预览', '退出阅读']) {
      await by(label).click()
      assert.ok(Math.abs((await offset()) - top) < 2, tag + ' moved after ' + label)
    }
  }
  assert.equal(await raw(travel), text)
})

test('typing in a heading updates only its outline label and structural edits rebuild the list', async (t) => {
  const { page, raw, by, editor } = await setup(t)
  await raw(travel, '# 第一章\n\n## 第二章\n\n### 第三章')
  await page.reload()
  await editor.waitFor()
  await by('文档大纲').click()
  const entries = page.locator('.outline > button')
  await entries.nth(2).waitFor()
  await editor.locator('h2').click()
  await page.keyboard.press(apple ? 'Meta+ArrowRight' : 'End')
  await page.evaluate(() => {
    const el = document.querySelector('.ProseMirror h3')
    const read = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent').get
    window.unrelatedReads = 0
    Object.defineProperty(el, 'textContent', {
      get() {
        window.unrelatedReads++
        return read.call(this)
      },
    })
  })
  await page.keyboard.insertText('补充')
  assert.equal(await entries.nth(1).textContent(), '第二章补充')
  assert.equal(await page.evaluate(() => window.unrelatedReads), 0)
  await page.keyboard.press('Enter')
  await page.keyboard.type('## ')
  await entries.nth(3).waitFor()
  assert.deepEqual(await entries.allTextContents(), ['第一章', '第二章补充', '空标题', '第三章'])
  await page.keyboard.press('Backspace')
  await entries.nth(3).waitFor({ state: 'detached' })
  assert.deepEqual(await entries.allTextContents(), ['第一章', '第二章补充', '第三章'])
})

async function slowFirstSave(t) {
  const { page } = await desktop(t)
  await page.evaluate(() => {
    const bridge = window.webkit.messageHandlers.znote
    const send = bridge.postMessage
    bridge.postMessage = async (req) => {
      if (req.action === 'write' && req.version === '1')
        await new Promise((resolve) => (window.finishFirstWrite = resolve))
      return send(req)
    }
  })
  await page.locator('.paper h1').click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('甲')
  await page.waitForFunction(() => !!window.finishFirstWrite)
  const saved = () => page.evaluate(() => window.calls.filter((c) => c.action === 'write').map((c) => c.text))
  return { page, saved }
}

test('a slow save drains later edits and immediate close saves the last source change', async (t) => {
  const { page, saved } = await slowFirstSave(t)
  await page.keyboard.insertText('乙')
  await page.evaluate(() => window.finishFirstWrite())
  await page.locator('.save-text:has-text("已保存")').waitFor()
  assert.deepEqual(await saved(), ['# 研究计划甲\n', '# 研究计划甲乙\n'])
  await page.getByRole('button', { name: 'Markdown 源码' }).click()
  await page.locator('.cm-content').click()
  await page.keyboard.press(selectAll)
  await page.keyboard.insertText('# 刚输入的内容')
  assert.equal(await page.evaluate(() => window.znoteClose()), true)
  assert.equal((await saved()).at(-1), '# 刚输入的内容')
})

test('a slow save that finishes during pinyin input waits for the confirmed character', async (t) => {
  const { page, saved } = await slowFirstSave(t)
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', { text: 'yi', selectionStart: 2, selectionEnd: 2 })
  await page.evaluate(() => window.finishFirstWrite())
  await page.locator('.save-text:has-text("未保存")').waitFor()
  assert.deepEqual(await saved(), ['# 研究计划甲\n'])
  await client.send('Input.insertText', { text: '乙' })
  await page.locator('.save-text:has-text("已保存")').waitFor()
  assert.deepEqual(await saved(), ['# 研究计划甲\n', '# 研究计划甲乙\n'])
})

const waitForTheme = (page, theme) =>
  page.waitForFunction((value) => getComputedStyle(document.documentElement).colorScheme === value, theme)

test('quotes have a slightly darker background in both note views and themes', async (t) => {
  const { page, by } = await setup(t)
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await waitForTheme(page, colorScheme)
    for (const mode of ['rich', 'preview']) {
      if (mode === 'preview') await by('阅读预览').click()
      const differences = await page.locator('.area.' + mode + ' blockquote').evaluate((quote) => {
        const rgb = (el) => getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number)
        const background = rgb(quote)
        return rgb(document.documentElement).map((channel, i) => channel - background[i])
      })
      assert.ok(
        differences.every((d) => d > 0 && d < 20),
        colorScheme + ' ' + mode,
      )
    }
    await by('富文本编辑').click()
  }
})

test('the top bar toggles the displayed theme, syncs with settings and remembers the override', async (t) => {
  const { page, updates } = await desktop(t)
  const light = page.getByRole('button', { name: '切换到浅色模式' })
  const dark = page.getByRole('button', { name: '切换到深色模式' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await light.locator('.lucide-sun').waitFor()
  await light.click()
  await waitForTheme(page, 'light')
  await dark.locator('.lucide-moon').waitFor()
  await updates()
  assert.ok(await page.getByRole('radio', { name: '浅色' }).isChecked())
  await page.getByRole('radio', { name: '跟随系统' }).check()
  await page.keyboard.press('Escape')
  await light.waitFor()
  await page.emulateMedia({ colorScheme: 'light' })
  await dark.click()
  await waitForTheme(page, 'dark')
  assert.ok(await page.evaluate(() => window.znoteClose()))
  await page.reload()
  await page.locator('.ProseMirror').waitFor()
  await light.waitFor()
  await waitForTheme(page, 'dark')
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.settings).theme), 'dark')
  await light.press('Enter')
  await waitForTheme(page, 'light')
  assert.equal(await page.evaluate(() => window.calls.some((call) => call.action === 'write')), false)
})

test('rapid theme clicks keep the editor selection and work without an open note', async (t) => {
  const { page, by, editor, raw } = await setup(t)
  await page.emulateMedia({ colorScheme: 'light' })
  const text = await raw(travel)
  await editor.locator('h1').dblclick()
  const selection = () => page.evaluate(() => document.getSelection().toString())
  const selected = await selection()
  assert.ok(selected)
  const toggle = page.locator('.top .theme-toggle')
  await toggle.dblclick()
  await waitForTheme(page, 'light')
  await toggle.click()
  await waitForTheme(page, 'dark')
  assert.equal(await selection(), selected)
  assert.ok(await editor.evaluate((el) => el === document.activeElement))
  assert.equal(await raw(travel), text)
  await page.evaluate(() => {
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle('空目录', { create: true })
  })
  await page.keyboard.press(apple ? 'Meta+o' : 'Control+o')
  await by('空目录').waitFor()
  await by('切换到浅色模式').click()
  await waitForTheme(page, 'light')
})

test('appearance follows a live system change, honors overrides and survives desktop restart', async (t) => {
  const { page, updates } = await desktop(t)
  const option = (name) => page.getByRole('radio', { name })
  await page.emulateMedia({ colorScheme: 'dark' })
  await waitForTheme(page, 'dark')
  await updates()
  assert.ok(await option('跟随系统').isChecked())
  await option('浅色').check()
  await waitForTheme(page, 'light')
  await option('浅色').press('ArrowRight')
  assert.ok(await option('深色').isChecked())
  await waitForTheme(page, 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => window.znoteClose()), true)
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.settings).theme), 'dark')
  await page.reload()
  await page.locator('.ProseMirror h1').waitFor()
  await waitForTheme(page, 'dark')
  await updates()
  assert.ok(await option('深色').isChecked())
  await option('跟随系统').check()
  await waitForTheme(page, 'light')
  await page.keyboard.press('Escape')
  await page.emulateMedia({ colorScheme: 'dark' })
  await waitForTheme(page, 'dark')
  await page.emulateMedia({ colorScheme: 'light' })
  await waitForTheme(page, 'light')
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.settings).theme), 'system')
  assert.equal(await page.evaluate(() => window.calls.some((call) => call.action === 'write')), false)
})

test('accent follows the chosen mode, persists and listens to other windows without saving again', async (t) => {
  const { page, updates } = await desktop(t)
  const color = () => page.locator('.ProseMirror').evaluate((el) => getComputedStyle(el).caretColor)
  const option = (name) => page.getByRole('radio', { name })
  await page.emulateMedia({ colorScheme: 'light' })
  await waitForTheme(page, 'light')
  const original = await color()
  await updates()
  assert.ok(await option('松石绿').isChecked())
  await option('松石绿').press('ArrowRight')
  assert.ok(await option('湖蓝').isChecked())
  const blue = await color()
  assert.notEqual(blue, original)
  await option('深色').check()
  assert.notEqual(await color(), blue)
  await page.keyboard.press('Escape')
  assert.ok(await page.evaluate(() => window.znoteClose()))
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.settings).accent), 'blue')
  await page.reload()
  await page.locator('.ProseMirror').waitFor()
  await updates()
  assert.ok(await option('湖蓝').isChecked())
  await option('浅色').check()
  assert.equal(await color(), blue)
  await page.evaluate(() => {
    for (const accent of ['teal', 'invalid'])
      window.dispatchEvent(new CustomEvent('znote:accent', { detail: { accent } }))
  })
  await page.waitForFunction(() => document.documentElement.dataset.accent === 'teal')
  assert.ok(await option('松石绿').isChecked())
  assert.equal(await color(), original)
  assert.equal(
    await page.evaluate(() => window.calls.some((call) => call.action === 'write' || call.prefs?.accent)),
    false,
  )
})

test('sidebar surfaces and hover colors follow the accent in both modes', async (t) => {
  const { page, by } = await setup(t)
  const background = (selector) =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor)
  const row = page.locator('.sidebar .row:not(.current)').first()
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await waitForTheme(page, colorScheme)
    const canvas = await background('html')
    let previous
    for (const name of ['湖蓝', '玫瑰红']) {
      await by('设置').click()
      await page.getByRole('radio', { name }).check()
      await by('返回笔记').click()
      await row.hover()
      const side = await background('.sidebar')
      const hover = await background('.sidebar .row:hover')
      const current = await background('.sidebar .row.current')
      assert.equal(new Set([side, hover, current]).size, 3)
      assert.equal(await background('html'), canvas)
      await by('设置').hover()
      assert.equal(await background('.settings-button'), hover)
      if (previous) {
        assert.notEqual(side, previous.side)
        assert.notEqual(hover, previous.hover)
      }
      previous = { side, hover }
    }
  }
})

test('theme changes recolor the current editor, preview and source without modifying note colors', async (t) => {
  const { page, editor, by, raw, source } = await setup(t)
  const text = await raw(travel)
  await page.emulateMedia({ colorScheme: 'light' })
  await waitForTheme(page, 'light')
  const color = (selector, key = 'color') =>
    page
      .locator(selector)
      .first()
      .evaluate((el, property) => getComputedStyle(el)[property], key)
  const light = await color('.paper')
  const accent = await color('.paper span[data-ink]')
  const mark = await color('.paper mark', 'backgroundColor')
  const current = await editor.elementHandle()
  await page.emulateMedia({ colorScheme: 'dark' })
  await waitForTheme(page, 'dark')
  assert.ok(await current.evaluate((el) => el.isConnected))
  const dark = await color('.paper')
  assert.notEqual(dark, light)
  const ink = await color('.paper span[data-ink]')
  assert.notEqual(ink, accent)
  assert.notEqual(await color('.paper mark', 'backgroundColor'), mark)
  await by('阅读预览').click()
  assert.equal(await color('.preview span[data-ink]'), ink)
  await by('Markdown 源码').click()
  await source.waitFor()
  const heading = await color('.cm-line span')
  await by('设置').click()
  await page.getByRole('radio', { name: '浅色' }).check()
  await by('返回笔记').click()
  assert.notEqual(await color('.cm-line span'), heading)
  assert.equal(await raw(travel), text)
  await page.reload()
  await source.waitFor()
  await by('退出源码').click()
  await page.locator('.paper').waitFor()
  await waitForTheme(page, 'light')
  assert.equal(await color('.paper'), light)
})

test('panels and switches transition without blocking clicks and honor reduced motion', async (t) => {
  const { page, by } = await setup(t)
  const sidebar = page.locator('.sidebar')
  const outline = page.locator('.outline')
  const duration = (selector, pseudo = null) =>
    page
      .locator(selector)
      .first()
      .evaluate((el, part) => getComputedStyle(el, part).transitionDuration, pseudo)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  assert.ok(parseFloat(await duration('.sidebar')) > 0)
  await by('文档大纲').click()
  await outline.getByText('散步路线').click()
  await by('收起大纲').click()
  await outline.waitFor({ state: 'hidden' })
  await by('收起侧边栏').click()
  await sidebar.waitFor({ state: 'hidden' })
  await by('展开侧边栏').click()
  await by('设置').click()
  assert.ok(parseFloat(await duration('.settings-switch span', '::before')) > 0)
  assert.ok(parseFloat(await duration('.theme-picker', '::before')) > 0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await duration('.settings-switch span', '::before'), '0s')
  assert.equal(await duration('.theme-picker', '::before'), '0s')
  await page.getByRole('switch', { name: '显示隐藏文件' }).click()
  await by('返回笔记').click()
  assert.equal(await duration('.sidebar'), '0s')
  await by('收起侧边栏').click()
  assert.ok(await sidebar.isHidden())
  await by('展开侧边栏').click()
  await by('文档大纲').click()
  assert.ok(await outline.isVisible())
  await by('更多操作').click()
  assert.equal(await page.locator('.menu').evaluate((el) => getComputedStyle(el).animationName), 'none')
})

test('read and switch modes without rewriting a Markdown note', async (t) => {
  const { page, by, raw, editor } = await setup(t)
  const original = await readFile('samples/' + travel, 'utf8')
  const bodyStyle = () =>
    page
      .locator('.paper > p')
      .first()
      .evaluate((el) => {
        const { fontSize, fontWeight } = getComputedStyle(el)
        return [fontSize, fontWeight]
      })
  await page.locator('.paper img[src^="data:image"]').waitFor()
  assert.deepEqual(await bodyStyle(), ['18px', '500'])
  assert.equal(await editor.locator('mark').textContent(), '鸭川河畔')
  await by('Markdown 源码').click()
  await page.locator('.cm-content').waitFor()
  await by('阅读预览').click()
  await page.locator('.preview mark').waitFor()
  assert.deepEqual(await bodyStyle(), ['18px', '500'])
  await by('富文本编辑').click()
  await editor.waitFor()
  await page.locator('button[title="旅行手记/旅行预算.csv"]').click()
  assert.match(await page.locator('.cm-content').innerText(), /日元/)
  await page.locator('button[title="旅行手记/京都秋色.jpg"]').click()
  await page.locator('.photo img').waitFor()
  assert.equal(await raw(travel), original)
})

test('keyboard zoom scales the whole window in reading, editing, source and images', async (t) => {
  const { page, by, raw, editor, source } = await setup(t)
  const original = await raw(travel)
  const width = (selector) => page.locator(selector).evaluate((el) => el.getBoundingClientRect().width)
  const sidebar = await width('.sidebar')
  const check = async (level) => {
    await page.waitForFunction(
      (n) => document.querySelector('.zoom button[title="恢复默认大小"]')?.textContent === n + '%',
      level,
    )
    assert.ok(Math.abs((await width('.sidebar')) - (sidebar * level) / 100) < 1)
  }
  const press = (key) => page.keyboard.press((apple ? 'Meta+' : 'Control+') + key)
  await editor.locator('h1').click()
  await press('=')
  await check(110)
  await by('阅读预览').click()
  await page.locator('.preview h1').click()
  await press('Shift+=')
  await check(120)
  await press('-')
  await check(110)
  await by('Markdown 源码').click()
  await source.click()
  await press('0')
  await check(100)
  await press('-')
  await check(90)
  await by('放大').click()
  await check(100)
  await page.locator('button[title="旅行手记/京都秋色.jpg"]').click()
  await page.waitForFunction(() => document.querySelector('.photo img')?.naturalWidth > 0)
  const fitted = await width('.photo img')
  await press('=')
  await check(110)
  assert.ok((await width('.photo img')) > 0 && fitted > 0)
  await page.evaluate(() => {
    for (let i = 0; i < 12; i++) window.znoteCommand('+')
  })
  await check(180)
  await page.evaluate(() => {
    for (let i = 0; i < 14; i++)
      window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: '-', cancelable: true }))
  })
  await check(70)
  assert.ok((await width('.photo img')) < fitted)
  await by('新建文件夹').click()
  await page.locator('dialog input').waitFor()
  await press('=')
  await check(70)
  await page.keyboard.press('Escape')
  await page.reload()
  await page.locator('.photo img').waitFor()
  await check(70)
  await press('0')
  await check(100)
  assert.equal(await raw(travel), original)
})

test('apply inline HTML, save, reload and edit from source', async (t) => {
  const { page, by, raw, create, save, editor, source } = await setup(t)
  await create('颜色示例')
  const file = '旅行手记/颜色示例.md'
  await editor.click()
  await page.keyboard.insertText('带颜色的文字')
  await page.keyboard.press(selectAll)
  await by('文字颜色').click()
  await by('红色').click()
  await by('下划线 (' + labelKey + 'U)').click()
  await by('高亮').click()
  await save()
  const text = await raw(file)
  assert.match(text, /<span style="color: #cd493d">/)
  assert.match(text, /<u>/)
  assert.match(text, /<mark>/)
  await page.reload()
  await editor.locator('mark').waitFor()
  assert.equal(await editor.innerText(), '带颜色的文字')
  assert.equal(
    await editor
      .locator('span[style]')
      .first()
      .evaluate((n) => n.style.color),
    'rgb(205, 73, 61)',
  )
  await by('Markdown 源码').click()
  await source.click()
  await page.keyboard.press(selectAll)
  await page.keyboard.insertText('# My note\n\n<span style="color: red">红色</span> 和 **粗体**')
  await by('富文本编辑').click()
  assert.equal(await editor.locator('strong').textContent(), '粗体')
  assert.equal(
    await editor
      .locator('span[style]')
      .first()
      .evaluate((n) => n.style.color),
    'red',
  )
  await save()
  assert.equal(await raw(file), '# My note\n\n<span style="color: red">红色</span> 和 **粗体**')
})

test('automatic save after edits and an immediate file switch retains rich Markdown', async (t) => {
  const { page, editor, raw } = await setup(t)
  await editor.locator('input[type=checkbox]').nth(1).check()
  await page.locator('.save-text:has-text("已保存")').waitFor()
  const text = await raw(travel)
  assert.match(text, /- \[x\] 给相机充电/)
  assert.match(text, /!\[京都秋色\]\(京都秋色.jpg\)/)
  assert.match(text, /<mark>鸭川河畔<\/mark>/)
  assert.match(text, /<span style="color: #218575">京都文化博物馆<\/span>/)
  assert.match(text, /\[行李清单\]\(行李清单.md\)/)
  await editor.locator('h1').click()
  await page.keyboard.press(apple ? 'Meta+ArrowRight' : 'End')
  await page.keyboard.insertText(' · 已改')
  await page.locator('button[title="备忘.txt"]').click()
  await page.locator('.cm-content').waitFor()
  assert.match(await raw(travel), /^# 京都散步计划 · 已改/)
})

test('external change blocks navigation until the local edit is saved as a copy', async (t) => {
  const { page, raw, editor, by } = await setup(t)
  await raw(travel, '外部修改')
  await editor.locator('h1').click()
  await page.keyboard.insertText('本地修改')
  await page.locator('button[title="备忘.txt"]').click()
  await page.locator('.problem').waitFor()
  assert.equal(await raw(travel), '外部修改')
  await by('另存副本').click()
  await page.locator('dialog input').fill('本地副本')
  await by('保存').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.match(await raw('旅行手记/本地副本.md'), /本地修改/)
  assert.equal(await raw(travel), '外部修改')
})

test('protect complex HTML, retain front matter, avoid script execution', async (t) => {
  const { page, raw, editor, by, save } = await setup(t)
  const original =
    '---\ntags: [abc]\n---\n\n<div style="color: red">样式<script>window.injected=1</script></div>\n'
  await raw(travel, original)
  await page.reload()
  await page.locator('.preview div[style]').waitFor()
  assert.equal(await page.evaluate(() => window.injected), undefined)
  assert.equal(await raw(travel), original)
  await by('Markdown 源码').click()
  await page.locator('.cm-content').click()
  await page.keyboard.press(selectAll)
  await page.keyboard.insertText('---\ntags: [abc]\n---\n\n# 标题\n')
  await by('退出源码').click()
  if (await page.locator('.preview').count()) await by('富文本编辑').click()
  await editor.locator('h1').click()
  await page.keyboard.insertText('更新')
  await save()
  assert.match(await raw(travel), /^---\ntags: \[abc\]\n---\n\n# .*更新/)
})

test('find by filename, create a directory, reject duplicate names', async (t) => {
  const { page, by, create } = await setup(t)
  await page.getByRole('textbox', { name: '搜索文件' }).fill('照片索引')
  await page.locator('.matches button').click()
  await page.locator('.cm-content').waitFor()
  await by('新建文件夹').click()
  await page.locator('dialog input').fill('随笔')
  await by('创建').click()
  await page.locator('button[title="资料库/随笔"]').waitFor()
  await create('周末.md')
  await page.locator('button[title="资料库/随笔/周末.md"]').waitFor()
  await by('新建笔记 (' + labelKey + 'N)').click()
  await by('更多操作').click()
  await by('重命名').click()
  await page.locator('dialog input').fill('周末')
  await by('确定').click()
  await page.locator('dialog .warning').waitFor()
})

test('only show formatting for selected text and keep it attached to that text', async (t) => {
  const { page, editor, by, raw, save } = await setup(t)
  const bar = page.getByRole('toolbar', { name: '文本格式' })
  assert.equal(await bar.isVisible(), false)
  await editor.locator('img[src]').waitFor()
  const line = await editor.locator(':scope > p').first().boundingBox()
  await page.mouse.move(line.x + 20, line.y + 15)
  await page.mouse.down()
  await page.mouse.move(line.x + 130, line.y + 15, { steps: 10 })
  assert.equal(await bar.isVisible(), false)
  await page.mouse.up()
  await bar.waitFor()
  const range = await page.evaluate(() =>
    document.getSelection().getRangeAt(0).getBoundingClientRect().toJSON(),
  )
  const box = await bar.boundingBox()
  assert.ok(box.y + box.height < range.top)
  assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize().width)
  const selected = await page.evaluate(() => document.getSelection().toString())
  await by('加粗 (' + labelKey + 'B)').click()
  await save()
  assert.ok((await raw(travel)).includes('**' + selected + '**'))
  await editor.locator('h1').click()
  await bar.waitFor({ state: 'hidden' })
  await page.keyboard.press('Shift+ArrowLeft')
  await bar.waitFor()
  await page.keyboard.press('Escape')
  await bar.waitFor({ state: 'hidden' })
  await by('Markdown 源码').click()
  await page.locator('.cm-content').waitFor()
  assert.equal(await bar.count(), 0)
})

test('formatting uses the visible range even before the last selectionchange arrives', async (t) => {
  const { page, editor, raw, by, save } = await setup(t)
  await raw(travel, '还好吧，测试一下')
  await page.reload()
  const paragraph = editor.locator('p')
  await paragraph.click()
  await paragraph.evaluate((p) => getSelection().setBaseAndExtent(p.firstChild, 8, p.firstChild, 5))
  const underline = by('下划线 (' + labelKey + 'U)')
  await underline.waitFor()
  const result = await underline.evaluate((button) => {
    // Extend the selection and press in the same task, before the browser
    // delivers the selectionchange that would normally update the editor.
    const selection = getSelection()
    const before = selection.toString()
    selection.extend(selection.focusNode, 4)
    const visible = selection.toString()
    const pointer = { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }
    button.dispatchEvent(new PointerEvent('pointerdown', pointer))
    const formatted = document.querySelector('.ProseMirror u')?.textContent
    button.dispatchEvent(new PointerEvent('pointerup', pointer))
    return { before, visible, formatted, selected: selection.toString() }
  })
  assert.deepEqual(result, {
    before: '试一下',
    visible: '测试一下',
    formatted: '测试一下',
    selected: '测试一下',
  })
  await save()
  assert.equal((await raw(travel)).trim(), '还好吧，<u>测试一下</u>')
})

test('a shrinking or cleared selection cannot format the old range', async (t) => {
  const { page, editor, raw, by } = await setup(t)
  await raw(travel, '选中正文，保留标点')
  await page.reload()
  const paragraph = editor.locator('p')
  await paragraph.click()
  await paragraph.evaluate((p) => getSelection().setBaseAndExtent(p.firstChild, 0, p.firstChild, 5))
  const bold = by('加粗 (' + labelKey + 'B)')
  await bold.waitFor()
  const marked = await bold.evaluate((button) => {
    const selection = getSelection()
    selection.extend(selection.focusNode, 4)
    button.click()
    const text = document.querySelector('.ProseMirror strong')?.textContent
    selection.collapseToEnd()
    button.click()
    return text
  })
  assert.equal(marked, '选中正文')
  assert.deepEqual(await paragraph.locator('strong').allTextContents(), ['选中正文'])
  assert.equal(await paragraph.textContent(), '选中正文，保留标点')
})

test('formatting responds on press, survives a short drag and never toggles twice on release', async (t) => {
  const { page, editor, raw, by, save } = await setup(t)
  await raw(travel, '还好吧，测试一下')
  await page.reload()
  await editor.locator('p').click()
  await page.keyboard.press('End')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft')
  const underline = by('下划线 (' + labelKey + 'U)')
  await underline.waitFor()
  const selected = () => page.evaluate(() => getSelection().toString())
  const press = async (button, drift = false) => {
    const box = await button.boundingBox()
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2)
    await page.mouse.down()
    if (drift) await page.mouse.move(box.x + box.width + 2, box.y + box.height / 2)
  }
  assert.equal(await selected(), '测试一下')
  await press(underline, true)
  assert.equal(await editor.locator('u').textContent(), '测试一下')
  await page.mouse.up()
  assert.equal(await underline.getAttribute('aria-pressed'), 'true')
  for (let i = 0; i < 4; i++) {
    await underline.click()
    assert.equal(await underline.getAttribute('aria-pressed'), String(i % 2 === 1))
    assert.equal(await selected(), '测试一下')
  }
  await by('加粗 (' + labelKey + 'B)').click()
  await by('高亮').click()
  await by('文字颜色').click()
  await press(by('绿色'), true)
  await page.mouse.up()
  assert.equal(await editor.locator('span[style]').textContent(), '测试一下')
  assert.equal(await editor.locator('strong').textContent(), '测试一下')
  assert.equal(await editor.locator('mark').textContent(), '测试一下')
  await by('段落样式').click()
  await by('标题 2').click()
  await editor.locator('h2').waitFor()
  assert.equal(await selected(), '测试一下')
  await by('链接').click()
  await page.getByLabel('链接地址').fill('https://example.com')
  await by('确定').click()
  await editor.locator('a[href="https://example.com"]').waitFor()
  await save()
  const note = await raw(travel)
  assert.match(note, /^## 还好吧，/)
  assert.ok(note.includes('测试一下') && note.includes('<u>') && note.includes('https://example.com'), note)
})

test('superscript and subscript switch, toggle off and save without raising the following text', async (t) => {
  const { page, by, editor, raw, save, source } = await setup(t)
  await raw(travel, '面积 x2\n\nH2')
  await page.reload()
  const lines = editor.locator('p')
  const selectLast = async (line) => {
    await line.click()
    await line.evaluate((p) => {
      const text = p.firstChild
      getSelection().setBaseAndExtent(text, text.length - 1, text, text.length)
    })
  }
  await selectLast(lines.first())
  const height = (await lines.first().boundingBox()).height
  await by('下标').click()
  assert.equal(await by('下标').getAttribute('aria-pressed'), 'true')
  await by('上标').click()
  assert.equal(await by('上标').getAttribute('aria-pressed'), 'true')
  assert.equal(await by('下标').getAttribute('aria-pressed'), 'false')
  assert.equal(await editor.locator('sub').count(), 0)
  assert.equal(await lines.first().locator('sup').textContent(), '2')
  assert.equal((await lines.first().boundingBox()).height, height)
  await by('上标').click()
  assert.equal(await editor.locator('sup,sub').count(), 0)
  await by('上标').click()
  await selectLast(lines.last())
  await by('下标').click()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.insertText('O')
  await save()
  const stored = '面积 x<sup>2</sup>\n\nH<sub>2</sub>O'
  assert.equal(await raw(travel), stored)
  const check = async (view) => {
    assert.deepEqual(await view.locator('p').allTextContents(), ['面积 x2', 'H2O'])
    assert.deepEqual(
      await view
        .locator('sup,sub')
        .evaluateAll((els) => els.map((el) => [el.textContent, getComputedStyle(el).verticalAlign])),
      [
        ['2', 'super'],
        ['2', 'sub'],
      ],
    )
  }
  await page.reload()
  await editor.locator('sub').waitFor()
  await check(editor)
  await by('阅读预览').click()
  await page.locator('.preview sub').waitFor()
  await check(page.locator('.preview'))
  await by('Markdown 源码').click()
  assert.match(await source.textContent(), /H<sub>2<\/sub>O/)
  await by('富文本编辑').click()
  await editor.locator('sup').waitFor()
  await check(editor)
})

test('adjacent scripts preserve rich formatting and undo as a single change', async (t) => {
  const { page, by, editor, raw, save } = await setup(t)
  const original = '第x<sub>i</sub><sup>2</sup>项\n\n前**<sup>注</sup>**后'
  await raw(travel, original)
  await page.reload()
  await editor.locator('strong').waitFor()
  assert.equal(await editor.locator('strong').textContent(), '注')
  assert.deepEqual(await editor.locator('sup').allTextContents(), ['2', '注'])
  await editor.locator('sub').click()
  await editor.locator('sub').evaluate((el) => getSelection().selectAllChildren(el))
  await by('上标').click()
  assert.equal(await editor.locator('sup').first().textContent(), 'i2')
  await page.keyboard.press(mod + 'z')
  assert.equal(await editor.locator('sub').textContent(), 'i')
  await page.keyboard.press(mod + 'Shift+z')
  assert.equal(await editor.locator('sub').count(), 0)
  await page.keyboard.press(mod + 'z')
  await by('文字颜色').click()
  await by('红色').click()
  await save()
  await page.reload()
  await editor.locator('sub').waitFor()
  assert.equal(await editor.locator('sub').textContent(), 'i')
  assert.equal(await editor.locator('sub').evaluate((el) => getComputedStyle(el).color), 'rgb(205, 73, 61)')
  assert.deepEqual(await editor.locator('sup').allTextContents(), ['2', '注'])
  await editor.locator('sub').click()
  await editor.locator('sub').evaluate((el) => getSelection().selectAllChildren(el))
  await by('清除文字格式').click()
  assert.equal(await editor.locator('sub').count(), 0)
  assert.equal(await editor.locator('p').first().textContent(), '第xi2项')
})

test('script markup with extra attributes or nested positions stays protected', async (t) => {
  const { page, raw, editor } = await setup(t)
  for (const text of ['注<sup id="n1">1</sup>', 'x<sup>a<sub>b</sub></sup>']) {
    await raw(travel, text)
    await page.reload()
    await page.locator('.preview sup').waitFor()
    assert.equal(await editor.count(), 0)
    assert.equal(await raw(travel), text)
  }
})

test('Chinese italics are visible, survive save and preview, and can be toggled from the keyboard', async (t) => {
  const { page, editor, by, raw, save } = await setup(t)
  const text = '中文斜体测试'
  await raw(travel, text)
  await page.reload()
  const paragraph = editor.locator('p').first()
  await paragraph.waitFor()
  const before = await paragraph.screenshot()
  await paragraph.click()
  await page.keyboard.press(selectAll)
  const italic = by('斜体 (' + labelKey + 'I)')
  await italic.click()
  assert.equal(await italic.getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('ArrowRight')
  await save()
  assert.equal((await raw(travel)).trim(), '*' + text + '*')
  const checkItalic = async (em) => {
    assert.equal(await em.textContent(), text)
    assert.equal(await em.evaluate((el) => getComputedStyle(el).fontStyle), 'italic')
    assert.equal(await em.evaluate((el) => getComputedStyle(el).fontSynthesisStyle), 'auto')
  }
  await page.reload()
  await checkItalic(editor.locator('em'))
  if (apple) assert.notDeepEqual(await paragraph.screenshot(), before, 'Chinese glyphs stayed upright')
  await by('阅读预览').click()
  await checkItalic(page.locator('.preview em'))
  await by('富文本编辑').click()
  await paragraph.click()
  await page.keyboard.press(selectAll)
  await page.keyboard.press(apple ? 'Meta+i' : 'Control+i')
  assert.equal(await editor.locator('em').count(), 0)
  await save()
  assert.equal((await raw(travel)).trim(), text)
})

test('the formatting bar tracks a selection when a short note is zoomed', async (t) => {
  const { page, raw, editor } = await setup(t)
  await raw(travel, '# 例子\n\n第一行\n\n第二行\n\n选中这里再缩放\n')
  await page.reload()
  await editor.locator('p').last().click()
  await page.keyboard.press('Shift+ArrowLeft')
  const bar = page.getByRole('toolbar', { name: '文本格式' })
  await bar.waitFor()
  for (const key of ['-', '-', '0', '=']) {
    await page.keyboard.press((apple ? 'Meta+' : 'Control+') + key)
    const gap = await bar.evaluate(async (el) => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      const selection = getSelection().getRangeAt(0).getBoundingClientRect()
      return selection.top - el.getBoundingClientRect().bottom
    })
    assert.ok(gap > 8 && gap < 12, 'toolbar gap: ' + gap)
  }
  await page.setViewportSize({ width: 740, height: 780 })
  for (let i = 0; i < 7; i++) await page.keyboard.press(mod + '=')
  await page.waitForFunction(() => {
    const rect = document.querySelector('.formats[data-open]')?.getBoundingClientRect()
    return rect && rect.left >= 0 && rect.right <= innerWidth
  })
})

test('moving an image keeps a single selection and never collapses other images', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  const a = '<img src="京都秋色.jpg" alt="大图" width="748">'
  const b = '<img src="京都秋色.jpg" alt="小图" title="秋天" width="152">'
  const before = ['上文', a, '手算', '给出例子', b, '后文'].join('\n\n')
  const after = ['上文', b, a, '手算', '给出例子', '后文'].join('\n\n')
  await raw(travel, before)
  await page.reload()
  const images = editor.locator('.note-image img[src]')
  const selected = editor.locator('.note-image.ProseMirror-selectednode img')
  const outlines = () =>
    images.evaluateAll((els) =>
      els.filter((el) => getComputedStyle(el.parentElement).outlineStyle !== 'none').map((el) => el.alt),
    )
  await images.nth(1).waitFor()
  await images.evaluateAll((els) => Promise.all(els.map((el) => el.decode())))
  await images.first().click()
  await images.nth(1).hover()
  assert.deepEqual(await outlines(), ['大图'])
  const large = await images.first().boundingBox()
  const small = await images.nth(1).boundingBox()
  await editor.evaluate((el) => {
    window.heights = []
    el.editor.on('transaction', ({ transaction }) => {
      if (transaction.docChanged)
        window.heights.push(el.querySelector('img[alt="大图"]').getBoundingClientRect().height)
    })
  })
  await page.mouse.move(small.x + 40, small.y + 22)
  await page.mouse.down()
  await page.mouse.move(large.x + 50, large.y + large.height * 0.4, { steps: 10 })
  await page.locator('.image-drop-line').waitFor()
  assert.ok((await page.locator('.image-drop-line').boundingBox()).y < large.y)
  assert.deepEqual(await page.evaluate(() => window.heights), [])
  await page.mouse.up()
  assert.deepEqual(await page.evaluate(() => window.heights), [large.height])
  assert.equal(await page.locator('.image-drag-preview,.image-drop-line').count(), 0)
  assert.equal(await selected.getAttribute('alt'), '小图')
  await images.nth(1).hover()
  assert.deepEqual(await outlines(), ['小图'])
  const resize = await dragImage(page, 'right', 1)
  await resize.move(-50)
  assert.deepEqual(await outlines(), ['大图'])
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await save()
  assert.equal(await raw(travel), after)
  await page.keyboard.press(mod + 'z')
  await save()
  assert.equal(await raw(travel), before)
  await page.keyboard.press(mod + 'Shift+z')
  await save()
  assert.equal(await raw(travel), after)
})

test('image drags scroll at the edge, cancel on Escape or outside the note and move down by one gap', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  const img = '<img src="京都秋色.jpg" alt="图" width="300">'
  const body = '\n\n后文'.repeat(50)
  await raw(travel, img + '\n\n说明' + body)
  await page.reload()
  const image = editor.locator('.note-image img[src]')
  await image.evaluate((el) => el.decode())
  const area = page.locator('.area.rich')
  const { x, y, height } = await area.boundingBox()
  const start = async () => {
    await image.hover()
    await page.mouse.down()
  }
  await start()
  await page.mouse.move(x + 150, y + height - 4)
  await page.waitForFunction(() => document.querySelector('.area.rich').scrollTop > 60)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await page.locator('.image-drag-preview,.image-drop-line').count(), 0)
  await area.evaluate((el) => (el.scrollTop = 0))
  await start()
  await page.mouse.move(x + 100, y - 10)
  await page.mouse.up()
  assert.equal(await editor.locator('.note-image:first-child').count(), 1)
  const caption = await editor.locator('p').first().boundingBox()
  await start()
  await page.mouse.move(caption.x + 10, caption.y + caption.height - 3, { steps: 5 })
  await page.mouse.up()
  await save()
  assert.equal(await raw(travel), '说明\n\n' + img + body)
})

async function dragImage(page, direction = 'right', index = 0) {
  const frame = page.locator('.note-image').nth(index)
  const image = frame.locator('img[src]')
  await image.evaluate((el) => el.decode())
  await image.hover()
  const grip = frame.locator('[data-resize-handle="' + direction + '"]')
  const rect = await grip.boundingBox()
  const x = rect.x + rect.width / 2
  const y = rect.y + rect.height / 2
  const { width, height } = await image.boundingBox()
  await page.mouse.move(x, y)
  await page.mouse.down()
  return {
    frame,
    image,
    width,
    height,
    move: (dx, dy = 0) => page.mouse.move(x + dx, y + dy, { steps: 6 }),
  }
}

test('Shift+Enter on a selected image opens a line below it and keeps the following text', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  const image = '![原图](京都秋色.jpg "秋天")'
  await raw(travel, image + '\n\n后文')
  await page.reload()
  await editor.locator('.note-image img[src]').click()
  await editor.locator('.note-image.ProseMirror-selectednode').waitFor()
  await page.keyboard.press('Shift+Enter')
  assert.equal(await editor.locator('.note-image').count(), 1)
  assert.deepEqual(await editor.locator('p').allTextContents(), ['', '后文'])
  await page.keyboard.press(mod + 'z')
  assert.deepEqual(await editor.locator('p').allTextContents(), ['后文'])
  await editor.locator('.note-image.ProseMirror-selectednode').waitFor()
  await page.keyboard.press(mod + 'Shift+z')
  await page.keyboard.insertText('图注')
  await save()
  assert.equal(await raw(travel), image + '\n\n图注\n\n后文')
  await page.reload()
  await editor.locator('.note-image img[src]').waitFor()
  assert.deepEqual(await editor.locator('p').allTextContents(), ['图注', '后文'])
})

test('undoing Shift+Enter immediately after pasting an image keeps the image', async (t) => {
  const { page, editor, create, save, raw } = await setup(t)
  await create('粘贴图片')
  await transferImage(page, 'paste')
  await editor.locator('.note-image.ProseMirror-selectednode img[src]').waitFor()
  await page.keyboard.press('Shift+Enter')
  assert.equal(await editor.locator('.note-image + p').count(), 1)
  await page.keyboard.press(mod + 'z')
  assert.equal(await editor.locator('p').count(), 0)
  await save()
  assert.equal(await raw('旅行手记/粘贴图片.md'), '![图片.jpg](assets/图片.jpg)')
})

test('native line break below a selected final image keeps its width and caption', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  const original = '前文\n\n<img src="京都秋色.jpg" alt="原图" title="秋天" width="240">'
  await raw(travel, original)
  await page.reload()
  await editor.locator('.note-image img[src]').click()
  await editor.locator('.note-image.ProseMirror-selectednode').waitFor()
  const lineBreak = (isComposing) =>
    editor.evaluate((el, init) => el.dispatchEvent(new InputEvent('beforeinput', init)), {
      bubbles: true,
      cancelable: true,
      inputType: 'insertLineBreak',
      isComposing,
    })
  assert.equal(await lineBreak(true), true)
  assert.equal(await lineBreak(false), false)
  await page.keyboard.insertText('接着写')
  await save()
  assert.equal(await raw(travel), original + '\n\n接着写')
  await page.reload()
  await editor.locator('.note-image img[width="240"][src]').waitFor()
  assert.equal(await editor.locator('.note-image + p').textContent(), '接着写')
})

test('resize a note image live, undo in one step and retain its width in preview and on disk', async (t) => {
  const { page, by, raw, save } = await setup(t)
  const original = await raw(travel)
  const { width, height, image, move } = await dragImage(page)
  const target = Math.round(width) - 215
  await move(-215)
  const live = await image.boundingBox()
  assert.equal(live.width, target)
  assert.ok(Math.abs(live.height - (height * target) / width) < 1)
  assert.equal(await page.locator('.save-text').textContent(), '已保存')
  await page.mouse.up()
  await save()
  const saved = await raw(travel)
  assert.ok(saved.includes('<img src="京都秋色.jpg" alt="京都秋色" width="' + target + '">'))
  assert.doesNotMatch(saved, /data:image|data-resize|note-image/)
  await page.keyboard.press(apple ? 'Meta+z' : 'Control+z')
  assert.equal((await image.boundingBox()).width, width)
  await page.keyboard.press(apple ? 'Meta+Shift+z' : 'Control+Shift+z')
  assert.equal((await image.boundingBox()).width, target)
  await page.reload()
  await image.evaluate((el) => el.decode())
  assert.equal((await image.boundingBox()).width, target)
  await by('阅读预览').click()
  const preview = page.locator('.preview img[src]')
  await preview.evaluate((el) => el.decode())
  assert.equal((await preview.boundingBox()).width, target)
  assert.equal(await page.locator('[data-resize-handle]').count(), 0)
  await by('富文本编辑').click()
  await image.hover()
  await page.getByRole('slider', { name: '图片宽度' }).dblclick()
  await save()
  assert.equal((await image.boundingBox()).width, width)
  assert.ok((await raw(travel)).includes('![京都秋色](京都秋色.jpg)'))
  assert.equal(await raw(travel), original)
})

test('corner resize cancels cleanly and a narrow column only limits the visible size', async (t) => {
  const { page, raw, save } = await setup(t)
  const text = '---\nname: 测试\n---\n\n![原图](京都秋色.jpg "插图 & 标题")\n\n![第二张](京都秋色.jpg)\n'
  await raw(travel, text)
  await page.reload()
  const first = await dragImage(page, 'bottom-right')
  await first.move(-150, -50)
  assert.ok((await first.image.boundingBox()).width < first.width)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal((await first.image.boundingBox()).width, first.width)
  assert.equal(await raw(travel), text)
  const drag = await dragImage(page, 'bottom-right')
  await drag.move(-150, -50)
  await page.mouse.up()
  const resized = (await drag.image.boundingBox()).width
  await save()
  const saved = await raw(travel)
  assert.match(saved, /^---\nname: 测试\n---\n\n<img [^>]+title="插图 &amp; 标题"/)
  assert.match(saved, /!\[第二张\]\(京都秋色\.jpg\)/)
  await page.setViewportSize({ width: 740, height: 480 })
  assert.ok((await drag.image.boundingBox()).width < resized)
  await page.setViewportSize({ width: 1260, height: 780 })
  assert.equal((await drag.image.boundingBox()).width, resized)
  const grow = await dragImage(page)
  await grow.move(400)
  await page.mouse.up()
  assert.ok(Math.abs((await grow.image.boundingBox()).width - first.width) < 1)
  await save()
  assert.ok((await raw(travel)).includes('width="' + Math.round(first.width) + '"'))
})

test('resizing an inserted image escapes its name, preserves the attachment and survives editing again', async (t) => {
  const { page, create, raw, save } = await setup(t)
  await create('图片宽度')
  const file = '旅行手记/图片宽度.md'
  await transferImage(page, 'paste', '地图 & 风景.jpg')
  const drag = await dragImage(page)
  const src = await drag.image.getAttribute('src')
  await drag.move(-200)
  await page.mouse.up()
  await save()
  const saved = await raw(file)
  assert.match(saved, /src="assets\/地图%20&amp;%20风景.jpg" alt="地图 &amp; 风景.jpg"/)
  await page.reload()
  await drag.image.evaluate((el) => el.decode())
  assert.equal(await drag.image.getAttribute('alt'), '地图 & 风景.jpg')
  assert.equal(await drag.image.getAttribute('src'), src)
  const next = await dragImage(page)
  await next.move(100)
  await page.mouse.up()
  await save()
  assert.equal(await raw(file), saved.replace(/width="\d+"/, 'width="' + (next.width + 100) + '"'))
})

test('insert a local image into assets beside its note with a relative Markdown link', async (t) => {
  const { page, by, raw, create, save } = await setup(t)
  await create('插图')
  await by('插入').click()
  const choice = page.waitForEvent('filechooser')
  await by('插入本地图片').click()
  await (
    await choice
  ).setFiles({
    name: '旅途 (2).jpg',
    mimeType: 'image/jpeg',
    buffer: await readFile('samples/旅行手记/京都秋色.jpg'),
  })
  await page.locator('.ProseMirror img[src^="data:image"]').waitFor()
  await save()
  assert.match(await raw('旅行手记/插图.md'), /\(assets\/旅途%20%282%29.jpg\)/)
  await page.getByTitle('旅行手记/assets', { exact: true }).click()
  await page.getByTitle('旅行手记/assets/旅途 (2).jpg').waitFor()
  assert.equal(await page.getByTitle('旅行手记/旅途 (2).jpg').count(), 0)
  await page.reload()
  await page.locator('.ProseMirror img[src^="data:image"]').waitFor()
})

async function attachmentSettings(page) {
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const form = page.getByRole('form', { name: '附件存放位置' })
  await form.waitFor()
  return {
    choice: form.locator('select'),
    name: form.locator('input'),
    preview: form.locator('.attachment-preview'),
    save: async () => {
      await form.locator('.primary').click()
      await form.locator('[role=status]', { hasText: '已保存' }).waitFor()
      await page.locator('.settings-back').click()
      await form.waitFor({ state: 'detached' })
    },
  }
}

async function transferImage(page, event, name = '图片.jpg') {
  await page.locator('.ProseMirror').evaluate(
    async (editor, { event, name }) => {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('我的笔记')
      const source = await (await root.getDirectoryHandle('旅行手记')).getFileHandle('京都秋色.jpg')
      const file = new File([await source.getFile()], name, { type: 'image/jpeg' })
      const data = new DataTransfer()
      data.items.add(file)
      editor.focus()
      const options = { bubbles: true, cancelable: true }
      const rect = editor.getBoundingClientRect()
      editor.dispatchEvent(
        event === 'paste'
          ? new ClipboardEvent('paste', { ...options, clipboardData: data })
          : new DragEvent('drop', {
              ...options,
              dataTransfer: data,
              clientX: rect.left + 120,
              clientY: rect.top + 30,
            }),
      )
    },
    { event, name },
  )
}

test('pasted and dropped images follow live workspace settings with unique names and relative links', async (t) => {
  const { page, create, raw, save, by } = await setup(t)
  const file = '旅行手记/图片测试.md'
  await create('图片测试')
  const images = page.locator('.ProseMirror img[src^="data:image"]')
  const first = await attachmentSettings(page)
  assert.equal(await first.choice.inputValue(), 'nested')
  assert.equal(await first.name.inputValue(), 'assets')
  assert.equal(await first.preview.textContent(), '我的笔记/旅行手记/assets/')
  await first.choice.selectOption('shared')
  await first.name.fill('资料\\图片 #1')
  assert.equal(await first.preview.textContent(), '我的笔记/资料/图片 #1/')
  await first.save()
  await transferImage(page, 'paste')
  await images.first().waitFor()
  await transferImage(page, 'drop')
  await images.nth(1).waitFor()
  await save()
  const original = await raw(file)
  assert.ok(original.includes('(../资料/图片%20%231/图片.jpg)'), original)
  assert.ok(original.includes('(../资料/图片%20%231/图片-1.jpg)'), original)
  await page.reload()
  await images.nth(1).waitFor()
  const second = await attachmentSettings(page)
  assert.equal(await second.choice.inputValue(), 'shared')
  assert.equal(await second.name.inputValue(), '资料/图片 #1')
  await second.choice.selectOption('same')
  await second.save()
  await transferImage(page, 'paste', '同目录.jpg')
  await images.nth(2).waitFor()
  const third = await attachmentSettings(page)
  await third.choice.selectOption('root')
  await third.save()
  await transferImage(page, 'paste', '根目录.jpg')
  await images.nth(3).waitFor()
  const last = await attachmentSettings(page)
  await by('恢复默认').click()
  await last.save()
  await transferImage(page, 'paste')
  await images.nth(4).waitFor()
  await save()
  const note = await raw(file)
  for (const link of [
    '(../资料/图片%20%231/图片.jpg)',
    '(同目录.jpg)',
    '(../根目录.jpg)',
    '(assets/图片.jpg)',
  ])
    assert.ok(note.includes(link), note)
  await by('阅读预览').click()
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll('.preview img')]
    return images.length === 5 && images.every((img) => img.naturalWidth > 0)
  })
})

test('invalid or occupied attachment paths cannot overwrite files or fall back to the note folder', async (t) => {
  const { page, create, raw } = await setup(t)
  const original = await raw(travel)
  await create('失败测试')
  const { name, save } = await attachmentSettings(page)
  for (const input of ['', '../外部', '/tmp/图片', 'D:\\images', 'a/../b', '//share/files']) {
    await name.fill(input)
    assert.ok(await page.locator('.attachment-settings .primary').isDisabled())
  }
  await name.fill('京都散步计划.md')
  await save()
  await transferImage(page, 'paste')
  await page.locator('.toast', { hasText: '不是文件夹' }).waitFor()
  assert.equal(await raw(travel), original)
  assert.equal(await raw('旅行手记/失败测试.md'), '')
  assert.equal(await page.locator('.ProseMirror img').count(), 0)
})

async function checkMenu(page) {
  const menu = page.locator('.menu:visible')
  await menu.waitFor()
  const problems = await menu.evaluate(async (el) => {
    // Allow both the selection toolbar and its submenu to react to scrolling or resizing.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const { left, top, right, bottom } = el.getBoundingClientRect()
    const errors = []
    if (left < 0 || top < 0 || right > innerWidth || bottom > innerHeight) errors.push('outside window')
    if (el.scrollWidth > el.clientWidth) errors.push('horizontal overflow')
    const bar = el.closest('.formats')?.getBoundingClientRect()
    if (bar && bar.top < bottom && top < bar.bottom) errors.push('covers selection toolbar')
    for (const button of el.querySelectorAll('button')) {
      const { x, y, width, height } = button.getBoundingClientRect()
      if (!button.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
        errors.push(button.getAttribute('aria-label') || button.innerText)
    }
    return errors
  })
  assert.deepEqual(problems, [])
}

test('only the workspace menu opens a folder, with the shortcut still available when collapsed', async (t) => {
  const { page, by } = await setup(t)
  const open = page.getByRole('button', { name: /^打开文件夹/ })
  await by('设置').click()
  await page.getByRole('main', { name: '设置' }).waitFor()
  assert.equal(await open.count(), 0)
  await page.keyboard.press('Escape')
  await by('更多操作').click()
  await checkMenu(page)
  assert.equal(await open.count(), 0)
  await page.keyboard.press('Escape')
  await page.locator('.vault-btn').click()
  assert.equal(await open.count(), 1)
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle('切换测试', { create: true })
  })
  await by('收起侧边栏').click()
  await page.keyboard.press(apple ? 'Meta+o' : 'Control+o')
  await by('切换测试').waitFor()
})

test('settings is a page and returns to the same editor, caret, undo stack and scroll position', async (t) => {
  const { page, by, editor, source, create, raw } = await setup(t)
  await create('设置测试')
  await raw('旅行手记/设置测试.md', '甲乙')
  await page.reload()
  await editor.locator('p').first().click()
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowLeft')
  await by('设置').click()
  await page.getByRole('heading', { name: '设置', exact: true }).waitFor()
  assert.equal(await page.locator('dialog, .menu, .formats').count(), 0)
  assert.equal(await page.getByRole('main').count(), 1)
  assert.ok(await editor.isHidden())
  assert.ok(await page.locator('.sidebar').isHidden())
  assert.equal(await page.locator('.resize').count(), 0)
  await page.getByLabel('附件文件夹').fill('未保存的目录')
  await page.keyboard.press('Escape')
  await page.keyboard.insertText('丙')
  assert.equal(await editor.textContent(), '甲丙乙')
  await by('设置').click()
  assert.equal(await page.getByLabel('附件文件夹').inputValue(), 'assets')
  await by('返回笔记').click()
  await page.keyboard.press(apple ? 'Meta+z' : 'Control+z')
  assert.equal(await editor.textContent(), '甲乙')
  await page.keyboard.press(selectAll)
  await page.locator('.formats').waitFor()
  await by('设置').click()
  assert.equal(await page.locator('.formats').count(), 0)
  await by('返回笔记').click()
  assert.equal(await page.evaluate(() => getSelection().toString()), '甲乙')
  await by('Markdown 源码').click()
  await source.click()
  await page.keyboard.press(selectAll)
  await page.keyboard.insertText('源码编辑')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press(apple ? 'Meta+,' : 'Control+,')
  await page.locator('.settings-page').waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.insertText('测')
  assert.equal(await source.textContent(), '源码编测辑')
  await page.keyboard.press(selectAll)
  await page.keyboard.insertText('正文\n\n'.repeat(100))
  await by('阅读预览').click()
  const area = page.locator('.area.preview')
  await area.evaluate((el) => (el.scrollTop = 560))
  await by('设置').click()
  await by('返回笔记').click()
  assert.equal(await area.evaluate((el) => el.scrollTop), 560)
  await by('设置').click()
  await page.keyboard.press(apple ? 'Meta+p' : 'Control+p')
  await page.locator('.search input:focus').waitFor()
  assert.equal(await page.locator('.settings-page').count(), 0)
})

test('folder settings fit beside an empty directory at the minimum sidebar width', async (t) => {
  const { page, by } = await setup(t)
  await page.evaluate(() => {
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle('空目录', { create: true })
  })
  await page.locator('.vault-btn').click()
  await page.locator('.folder-picker button', { hasText: '打开文件夹' }).click()
  await by('空目录').waitFor()
  assert.equal(await page.getByText('打开文件夹', { exact: true }).count(), 0)
  const handle = await page.locator('.resize').boundingBox()
  await page.mouse.move(handle.x + handle.width / 2, 180)
  await page.mouse.down()
  await page.mouse.move(180, 180)
  await page.mouse.up()
  assert.equal((await page.locator('.sidebar').boundingBox()).width, 205)
  await by('设置').click()
  const hidden = page.getByRole('switch', { name: '显示隐藏文件' })
  await hidden.click()
  assert.equal(await hidden.getAttribute('aria-checked'), 'true')
  await by('返回').click()
  await page.locator('.blank h2').waitFor()
  await by('刷新目录').click()
  assert.ok(await page.locator('.tree-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await by('设置').click()
  assert.equal(await hidden.getAttribute('aria-checked'), 'true')
})

test('the sidebar, file, document and table menus fit in a small window', async (t) => {
  const { page, by, editor } = await setup(t)
  await page.setViewportSize({ width: 740, height: 480 })
  for (const button of [page.locator('.vault-btn'), by('更多操作')]) {
    await button.click()
    await checkMenu(page)
    await page.keyboard.press('Escape')
  }
  await page.locator('.row.current .file').click({ button: 'right' })
  await checkMenu(page)
  await page.keyboard.press('Escape')
  await by('插入').click()
  await checkMenu(page)
  await by('插入表格').click()
  await editor.locator('th,td').first().click()
  await by('插入').click()
  await checkMenu(page)
  await by('向下插入行').click()
  assert.equal(await editor.locator('tr').count(), 4)
})

test('paragraph styles and colors follow the selection on resize and scroll', async (t) => {
  const { page, by, raw, editor } = await setup(t)
  await raw(travel, '# 阅读笔记\n\n' + '第一章的读书笔记。\n\n'.repeat(40))
  await page.reload()
  const paragraph = editor.locator('p').nth(15)
  for (const [button, y] of [
    ['段落样式', 270],
    ['文字颜色', 394],
  ]) {
    await paragraph.evaluate((p, y) => {
      p.parentElement.focus()
      const selection = getSelection()
      selection.setBaseAndExtent(p.firstChild, y === 270 ? 0 : 1, p.firstChild, 5)
      p.closest('.area').scrollTop += selection.getRangeAt(0).getBoundingClientRect().top - y
    }, y)
    await by(button).click()
    if (button === '段落样式') await page.setViewportSize({ width: 740, height: 480 })
    await checkMenu(page)
    await page.locator('.area').evaluate((area) => (area.scrollTop += 92))
    await checkMenu(page)
    await page.keyboard.press('Escape')
  }
})

async function desktop(t, automatic = false, blank = false) {
  const page = await browser.newPage({ viewport: { width: 740, height: 480 }, locale: 'zh-CN' })
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  await page.clock.install()
  const startup = { automatic, blank }
  await page.addInitScript(({ automatic, blank }) => {
    // The desktop bridge belongs to the editor, never to a preview frame.
    if (window !== window.top) return
    let workspaces = [
      '/论文/research',
      '/实验/research',
      '/已移动/文献综述',
      '/非常长的文件夹名称'.repeat(6) + '/研究/资料汇总',
      'C:\\Users\\Student\\Documents\\科研记录',
      '/文稿/选题',
      '/工作/周报',
      '/项目/笔记',
      '/课程/概率论',
      '/备份/实验笔记',
    ]
    let id = workspaces[0]
    let token = 1
    window.calls = []
    window.latest = '0.3.2'
    localStorage.setItem('znote:last:' + id, JSON.stringify('笔记.md'))
    localStorage.setItem('znote:stars:' + id, JSON.stringify(['笔记.md']))
    localStorage.setItem('znote:stars:' + workspaces[1], '[]')
    localStorage.setItem('znote:stars:' + workspaces[4], JSON.stringify(['Windows 笔记.md']))
    localStorage.setItem('znote:last:/离线目录', JSON.stringify('离线.md'))
    localStorage.setItem('znote:zoom', '120')
    localStorage.setItem('znote:width', '205')
    localStorage.setItem('znote:hidden', 'true')
    localStorage.setItem('znote:last:/损坏的一项', '{')
    const prefs = JSON.parse(sessionStorage.getItem('settings') || '{}')
    const states = JSON.parse(sessionStorage.getItem('states') || '{}')
    const write = () => {
      sessionStorage.setItem('settings', JSON.stringify(prefs))
      sessionStorage.setItem('states', JSON.stringify(states))
    }
    const postMessage = async (req) => {
      window.calls.push(req)
      const { action, path } = req
      if (action === 'preferences') return prefs
      if (action === 'noteViewport') return true
      if (action === 'migrate') {
        for (const record of req.states) states[record.path] = record
        Object.assign(prefs, req.prefs, { storageVersion: 1 })
        write()
        return prefs
      }
      if (action === 'savePreferences') {
        if (window.failPreferences) throw Error('配置目录只读')
        Object.assign(prefs, req.prefs)
        write()
        return true
      }
      if (action === 'updateInfo') return { version: '0.3.1', automatic }
      if (action === 'checkUpdate') return window.latest
      if (action === 'downloadUpdate' && window.hold) return new Promise((r) => (window.releaseDownload = r))
      if (action === 'setUpdates' || action === 'downloadUpdate' || action === 'installUpdate') return true
      if (action === 'start' && blank) {
        id = ''
        return { id, name: '', blank: true, sample: false, token: String(token), workspaces }
      }
      if (action === 'pick') {
        if (!window.picked) return null
        id = window.picked
        return {
          id,
          name: id.split('/').at(-1),
          sample: false,
          token: String(++token),
          workspaces,
          state: states[id],
        }
      }
      if (action !== 'start' && req.token !== String(token)) throw Error('已切换文件夹')
      if (action === 'clonePick') return window.cloneParent ?? null
      if (action === 'clone') {
        if (req.sync.op === 'cancel') return true
        if (window.cloneFailure) throw Error(window.cloneFailure)
        if (path !== window.cloneParent) throw Error('未选择位置')
        if (req.sync.op === 'preview') {
          window.previewed = JSON.stringify(req.sync.config)
          return { plan: { id: 'clone-ticket', changes: [{ path: '笔记.md', kind: 'download' }] } }
        }
        if (req.sync.ticket !== 'clone-ticket' || JSON.stringify(req.sync.config) !== window.previewed)
          throw Error('克隆预览已过期')
        id = path + '/notes'
        workspaces.push(id)
        window.syncState = { config: req.sync.config }
        return { id, name: 'notes', state: {}, token: String(++token), workspaces, sample: false }
      }
      if (action === 'sync') {
        const q = req.sync
        const status = (window.syncState ??= {})
        if (q.op === 'suggest') return {}
        if (q.op === 'preview' || q.op === 'plan') {
          if (window.offline) return { error: '网络不可用' }
          if (q.op === 'preview') window.draft = q.config
          const changes = window.syncFiles ?? [{ path: '笔记.md', kind: 'upload' }]
          if (window.holdPlan) await new Promise((r) => (window.resumePlan = r))
          if (window.upToDate) return { ...status, last: Date.now() }
          return {
            ...status,
            plan: { id: 'expected', changes },
          }
        }
        if (q.op === 'apply') {
          if (q.ticket !== 'expected') throw Error('未确认')
          status.config ??= window.draft
          status.head = 'local'
        }
        if (q.op === 'settings') status.config = q.config
        if (q.op === 'protocol') {
          if (!q.manual || q.config.url !== status.config.url) throw Error('连接已改变')
          if (window.failProtocol) return { error: 'GitHub 没有接受本机的 SSH 密钥。' }
          const url = status.config.url
          status.config = {
            ...status.config,
            url: url.startsWith('https://')
              ? url.replace('https://github.com/', 'git@github.com:')
              : url.replace('git@github.com:', 'https://github.com/'),
          }
        }
        if (q.op === 'disconnect') return (window.syncState = {})
        if (q.op === 'checkpoint' && !window.diskUnchanged) status.head = 'next'
        if (q.op === 'push') {
          if (window.uploadFailure) {
            status.log = [{ at: Date.now(), text: window.uploadFailure }]
            return { ...status, error: window.uploadFailure }
          }
          status.remote = status.head
          status.last = Date.now()
          status.log = [{ at: status.last, text: '同步完成' }]
        }
        return { ...status }
      }
      if (action === 'saveWorkspace') {
        if (window.holdWrites) await new Promise((r) => (window.resumeWrite = r))
        if (req.state.path !== id) throw Error('保存到了错误的空间')
        states[id] = { ...states[id], ...req.state }
        write()
        return true
      }
      if ((action === 'workspace' || action === 'newWindow') && path.includes('已移动'))
        throw Error('无法打开这个目录')
      if (action === 'workspace') {
        id = path
        if (window.openSync) {
          window.syncState = { config: window.openSync }
          states[id] = { last: '笔记.md' }
        }
        token++
      }
      if (action === 'start' || action === 'workspace') {
        return {
          id,
          name: id.split(/[\\/]/).pop(),
          workspaces,
          state: states[id],
          token: String(token),
          insensitive: true,
          sample: false,
        }
      }
      if (action === 'forget') return (workspaces = workspaces.filter((p) => p !== path))
      if (action === 'list') return window.entries?.[path] ?? [{ path: '笔记.md', dir: false }]
      if (action === 'read')
        return { kind: 'text', content: window.testNotes?.[path] ?? '# 研究计划\n', version: '1', size: 15 }
      if (action === 'copyPath') return true
      if (action === 'newWindow' || action === 'fileDrag') return true
      if (action === 'copyFile') {
        window.copied = path
        window.noteCopy = req.note
        return true
      }
      if (action === 'canPaste') return !!window.copied
      if (action === 'pasteFile') {
        if (req.choice === 'cancel') return null
        if (window.noteCopy && !req.plan && !req.choice) return window.noteCopy
        if (window.holdCopy) await new Promise((r) => (window.finishCopy = r))
        const file = req.name ? '来自另一窗口.md' : window.copied.split('/').pop()
        const result = (path ? path + '/' : '') + file
        window.entries[path].push({ path: result, dir: false })
        return result
      }
      if (['trash', 'move', 'duplicate'].includes(action)) {
        if (window.failFileAction) throw Error('文件被占用')
        const entries = window.entries
        const inside = (p) => p === path || p.startsWith(path + '/')
        const next = (p) => req.destination + p.slice(path.length)
        const rows = Object.values(entries).flat()
        const kept = action === 'duplicate' ? rows : rows.filter((e) => !inside(e.path))
        const moved =
          action === 'trash'
            ? []
            : rows.filter((e) => inside(e.path)).map((e) => ({ ...e, path: next(e.path) }))
        window.entries = { '': [] }
        for (const entry of [...kept, ...moved]) {
          const dir = entry.path.split('/').slice(0, -1).join('/')
          ;(window.entries[dir] ??= []).push(entry)
          if (entry.dir) window.entries[entry.path] ??= []
        }
        return true
      }
      if (action === 'write') {
        if (window.failSave) throw Error('文件已在外部修改')
        if (window.entries)
          Object.values(window.entries)
            .flat()
            .find((e) => e.path === path).modified = Date.now()
        return '2'
      }
      throw Error(action)
    }
    window.webkit = { messageHandlers: { znote: { postMessage } } }
  }, startup)
  await page.goto(origin)
  await page.locator(blank ? '.blank .primary' : '.ProseMirror h1').waitFor()
  const menu = () => page.locator('.vault-btn').click()
  const pick = async (path) => {
    await page.evaluate((path) => (window.picked = path), path)
    await menu()
    await page.locator('.folder-picker > button', { hasText: '打开文件夹' }).click()
  }
  const updates = async () => {
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await page.locator('.settings-page .updates').waitFor()
  }
  return { page, menu, pick, updates }
}

test('the Mac wheel area follows the visible note without sending updates while scrolling', async (t) => {
  const { page } = await desktop(t)
  const check = () =>
    page.waitForFunction(() => {
      const r = document.querySelector('.area').getBoundingClientRect()
      const last = window.calls.findLast((c) => c.action === 'noteViewport')
      return [r.x, r.y, r.width, r.height].every((v, i) => v === last?.rect?.[i])
    })
  await check()
  await page.getByRole('button', { name: '收起侧边栏' }).click()
  await page.waitForFunction(() => document.querySelector('.area').getBoundingClientRect().left === 0)
  await check()
  await page.setViewportSize({ width: 1090, height: 680 })
  await check()
  const area = page.locator('.area')
  await area.locator('.ProseMirror').fill('滚动段落\n'.repeat(200))
  await area.hover()
  const count = () => page.evaluate(() => window.calls.filter((c) => c.action === 'noteViewport').length)
  const before = await count()
  await page.mouse.wheel(0, 230)
  await page.waitForFunction(() => document.querySelector('.area').scrollTop > 0)
  assert.equal(await count(), before)
  for (const name of ['阅读预览', 'Markdown 源码', '富文本编辑']) {
    const index = await count()
    await page.getByRole('button', { name, exact: true }).click()
    await check()
    assert.ok((await count()) > index)
  }
  await page.evaluate(() => window.znoteCommand(','))
  await page.locator('.settings-page').waitFor()
  await check()
  await page.getByRole('button', { name: '返回笔记' }).click()
  await area.waitFor()
  await check()
})

test('the settings page scrolls within a small desktop window and keeps the back button in view', async (t) => {
  const { page, updates } = await desktop(t)
  await updates()
  const form = page.locator('.settings-page')
  assert.equal(await page.locator('dialog[open], .menu').count(), 0)
  const area = form.locator('.settings-scroll')
  await page.getByLabel('附件文件夹').fill('自定义目录/'.repeat(28) + '图片')
  assert.ok(
    await area.evaluate((el) => el.scrollWidth === el.clientWidth && el.scrollHeight > el.clientHeight),
  )
  await form.locator('.update-actions button').scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: '返回笔记' }).click()
  await page.locator('.ProseMirror').waitFor()
  await page.getByRole('button', { name: '收起侧边栏' }).click()
  await page.evaluate(() => window.znoteCommand(','))
  await form.getByRole('button', { name: '返回笔记' }).click()
  await page.locator('.ProseMirror').waitFor()
  assert.ok(await page.locator('.sidebar').isHidden())
})

test('sidebar names are slightly smaller than body text and leave room for row actions', async (t) => {
  const { page } = await desktop(t)
  const path = '资料/很长的文件名用于检查省略号和扩展名.md'
  await page.evaluate((path) => {
    window.entries = {
      '': [
        { path: '资料', dir: true },
        { path: '笔记.md', dir: false },
      ],
      资料: [{ path, dir: false }],
    }
  }, path)
  await page.getByRole('button', { name: '刷新目录' }).click()
  const folder = page.locator('.root-files .file[title="资料"]')
  await folder.click()
  const file = page.locator('.root-files .file[title="' + path + '"]')
  await file.hover()
  await page.getByRole('button', { name: '操作 ' + path, exact: true }).waitFor()
  const size = (locator) => locator.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
  const expected = (await size(page.locator('.ProseMirror'))) - 2
  assert.equal(await size(folder.locator('.name')), expected)
  assert.equal(await size(file.locator('.name')), expected)
  assert.equal(await size(page.locator('.favorites .name')), expected)
  const layout = await file.evaluate((el) => {
    const name = el.querySelector('.name')
    const suffix = el.querySelector('.suffix').getBoundingClientRect()
    const actions = el.parentElement.querySelector('.row-hit').getBoundingClientRect()
    const tree = el.closest('.tree-scroll')
    return {
      truncated: name.scrollWidth > name.clientWidth && getComputedStyle(name).textOverflow === 'ellipsis',
      suffixVisible: suffix.width > 0 && suffix.right <= actions.left,
      overflow: tree.scrollWidth > tree.clientWidth,
    }
  })
  assert.deepEqual(layout, { truncated: true, suffixVisible: true, overflow: false })
  await page.getByRole('textbox', { name: '搜索文件' }).fill('很长')
  assert.equal(await size(page.locator('.matches .name')), expected)
})

test('file order mixes folders and files at every level and persists per workspace', async (t) => {
  const { page, pick } = await desktop(t)
  await page.evaluate(() => {
    window.entries = {
      '': [
        { path: '10.md', dir: false, modified: 4, created: 2 },
        { path: '资料', dir: true, modified: 3, created: 3 },
        { path: '2.md', dir: false, modified: 2, created: 1 },
        { path: '笔记.md', dir: false, modified: 1, created: 4 },
      ],
      资料: [
        { path: '资料/B', dir: true, modified: 20, created: 20 },
        { path: '资料/A.md', dir: false, modified: 20, created: 10 },
        { path: '资料/C.md', dir: false, modified: 10, created: 30 },
      ],
      '资料/B': [
        { path: '资料/B/D', dir: true },
        { path: '资料/B/C.md', dir: false },
        { path: '资料/B/A', dir: true, modified: 50 },
        { path: '资料/B/B.md', dir: false, modified: 60 },
      ],
    }
  })
  const by = (name) => page.getByRole('button', { name, exact: true })
  await by('刷新目录').click()
  await page.locator('.root-files .file[title="资料"]').click()
  const check = async (root, child) => {
    await page.waitForFunction(
      ([root, child]) => {
        const names = (selector) =>
          Array.from(document.querySelectorAll(selector + ' > div > .row .file'), (el) =>
            el.title.split('/').pop(),
          ).join(',')
        return names('.root-files') === root && names('.root-files > div > .branch') === child
      },
      [root, child],
    )
  }
  await check('2.md,10.md,笔记.md,资料', 'A.md,B,C.md')
  for (const [choice, expected, child] of [
    ['文件名 降序', '资料,笔记.md,10.md,2.md', 'C.md,B,A.md'],
    ['文件名 升序', '2.md,10.md,笔记.md,资料', 'A.md,B,C.md'],
    ['创建时间 旧到新', '2.md,10.md,资料,笔记.md', 'A.md,B,C.md'],
    ['创建时间 新到旧', '笔记.md,资料,10.md,2.md', 'C.md,B,A.md'],
    ['修改时间 旧到新', '笔记.md,2.md,资料,10.md', 'C.md,A.md,B'],
    ['修改时间 新到旧', '10.md,资料,2.md,笔记.md', 'A.md,B,C.md'],
  ]) {
    await by('文件排序').click()
    await checkMenu(page)
    const compact = await page.locator('.file-order').evaluate((menu) => {
      const rows = Array.from(menu.querySelectorAll('button'), (b) => b.getBoundingClientRect())
      return (
        menu.offsetWidth <= 156 &&
        rows.length === 6 &&
        rows.every((r, i) => !i || r.top >= rows[i - 1].bottom)
      )
    })
    assert.ok(compact, 'expected six options in a compact single column')
    assert.equal(await page.locator('.file-order [aria-pressed=true] svg').count(), 1)
    await by(choice).click()
    await check(expected, child)
  }
  await page.locator('.file[title="资料/B"]').click()
  const deep = page.locator('.branch .branch .file')
  await deep.last().waitFor()
  assert.deepEqual(await deep.evaluateAll((items) => items.map((el) => el.title)), [
    '资料/B/B.md',
    '资料/B/A',
    '资料/B/C.md',
    '资料/B/D',
  ])
  await page.locator('.paper h1').click()
  await page.keyboard.insertText('更新')
  await page.locator('.save-text').click()
  await check('笔记.md,10.md,资料,2.md', 'A.md,B,C.md')
  await page.evaluate(() => {
    window.entries.资料.find((e) => e.path === '资料/B').modified = 40
    window.dispatchEvent(new Event('znote:changed'))
  })
  await check('笔记.md,10.md,资料,2.md', 'B,A.md,C.md')
  assert.equal(await deep.count(), 4)
  await pick('/实验/research')
  await page.locator('.paper h1').waitFor({ state: 'detached' })
  await by('文件排序').click()
  assert.equal(await by('文件名 升序').getAttribute('aria-pressed'), 'true')
  await page.reload()
  await page.locator('.paper h1').waitFor()
  await by('文件排序').click()
  assert.equal(await by('修改时间 新到旧').getAttribute('aria-pressed'), 'true')
})

test('desktop migrates every legacy space once before opening files and keeps new settings on restart', async (t) => {
  const { page } = await desktop(t)
  const { actions, records } = await page.evaluate(() => ({
    actions: window.calls.map((c) => c.action),
    records: window.calls.find((c) => c.action === 'migrate').states,
  }))
  assert.deepEqual(actions.slice(0, 2), ['preferences', 'migrate'])
  assert.equal(records.find((r) => r.path === '/离线目录').last, '离线.md')
  assert.deepEqual(records.find((r) => r.path === '/实验/research').stars, [])
  assert.deepEqual(records.find((r) => r.path.startsWith('C:')).stars, ['Windows 笔记.md'])
  assert.ok(await page.evaluate(() => window.calls.find((c) => c.action === 'list').hidden))
  assert.equal(await page.locator('.app').evaluate((el) => el.style.getPropertyValue('--sidebar')), '205px')
  await page.getByTitle('取消收藏').click()
  await page.setViewportSize({ width: 1160, height: 720 })
  await page.getByTitle('放大').click()
  assert.equal(await page.evaluate(() => window.znoteClose()), true)
  assert.equal(await page.evaluate(() => localStorage.getItem('znote:zoom')), '120')
  await page.reload()
  await page.locator('.paper h1').waitFor()
  await page.getByTitle('收藏', { exact: true }).waitFor()
  assert.equal(await page.getByTitle('恢复默认大小').textContent(), '130%')
  assert.equal(await page.evaluate(() => window.calls.some((c) => c.action === 'migrate')), false)
})

test('workspace names follow full paths across switches and reloads without renaming files', async (t) => {
  const { page, menu, pick } = await desktop(t)
  const a = '/论文/research',
    b = '/实验/research',
    win = 'C:\\Users\\Student\\Documents\\科研记录'
  const input = page.getByRole('textbox', { name: '空间名称' })
  const edit = async (path) => {
    await menu()
    await page.getByRole('button', { name: '重命名笔记空间 ' + path, exact: true }).click()
    await input.waitFor()
  }
  const rename = async (path, name) => {
    await edit(path)
    await input.fill(name)
    await input.press('Enter')
    await page.locator('dialog').waitFor({ state: 'detached' })
  }
  const title = page.locator('.vault-btn .name')
  const preferences = () => page.evaluate(() => JSON.parse(sessionStorage.settings).workspaceNames)
  const state = await page.evaluate(async () => {
    await window.znoteClose()
    return sessionStorage.states
  })
  await rename(a, '  论文精读  ')
  await rename(b, '实验记录')
  await rename(win, '研究 / 2026')
  assert.equal(await title.textContent(), '论文精读')
  assert.equal(await page.locator('.root-name').textContent(), '论文精读')
  assert.deepEqual(await preferences(), { [a]: '论文精读', [b]: '实验记录', [win]: '研究 / 2026' })
  assert.equal(await page.evaluate(() => sessionStorage.states), state)
  assert.ok(
    await page.evaluate(
      () =>
        !window.calls.some((c) => ['workspace', 'newWindow', 'rename', 'write', 'create'].includes(c.action)),
    ),
  )
  await page.reload()
  await page.locator('.paper h1').waitFor()
  assert.equal(await title.textContent(), '论文精读')
  await menu()
  assert.equal(await page.locator('.workspace-open[aria-current]').getAttribute('title'), a)
  assert.equal(await page.getByTitle(b).locator('.workspace-path').textContent(), b)
  assert.match(await page.getByTitle(win).innerText(), /研究 \/ 2026/)
  await page.getByTitle(b).click()
  assert.equal(await page.evaluate(() => window.calls.find((c) => c.action === 'newWindow')?.path), b)
  assert.equal(await title.textContent(), '论文精读')
  await pick(b)
  await page.locator('.blank h2').waitFor()
  assert.equal(await title.textContent(), '实验记录')
  assert.equal(await page.locator('.blank h2').textContent(), '实验记录')
  await edit(b)
  assert.equal(await input.inputValue(), '实验记录')
  await page.getByRole('button', { name: '恢复原名' }).click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.equal(await title.textContent(), 'research')
  assert.deepEqual(await preferences(), { [a]: '论文精读', [win]: '研究 / 2026' })
  await pick(a)
  await page.locator('.paper h1').waitFor()
  assert.equal(await title.textContent(), '论文精读')
  assert.equal(await page.evaluate(() => window.calls.filter((c) => c.action === 'pick').length), 2)
})

test('empty names, cancelled edits and failed writes keep the current workspace name', async (t) => {
  const { page, menu } = await desktop(t)
  const input = page.getByRole('textbox', { name: '空间名称' })
  await menu()
  await page.locator('.workspace-rename').first().click()
  await input.fill('   ')
  await input.press('Enter')
  await page.getByText('请填写空间名称。').waitFor()
  await page.evaluate(() => (window.failPreferences = true))
  await input.fill('不应保存')
  await input.press('Enter')
  await page.locator('dialog .warning', { hasText: '无法保存' }).waitFor()
  assert.equal(await input.inputValue(), '不应保存')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.vault-btn .name').textContent(), 'research')
  await page.evaluate(() => (window.failPreferences = false))
  await menu()
  await page.locator('.workspace-rename').first().click()
  await input.fill('很长的空间名'.repeat(30))
  await input.press('Enter')
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.ok(await page.locator('.side-top').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await menu()
  assert.ok(await page.locator('.workspaces').evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok(await page.locator('.workspace-rename').first().isVisible())
})

test('renaming the sample space preserves the real sample folder and note', async (t) => {
  const { page, by, raw } = await setup(t)
  const original = await raw(travel)
  await page.locator('.vault-btn').click()
  await by('重命名笔记空间').click()
  await page.getByLabel('空间名称').fill('临时试写')
  await page.locator('dialog .primary').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  await page.reload()
  await page.locator('.paper h1').waitFor()
  await by('临时试写').waitFor()
  assert.equal(await raw(travel), original)
})

test('attachment settings are per workspace and survive a switch with the same directory name', async (t) => {
  const { page, pick } = await desktop(t)
  const first = await attachmentSettings(page)
  await first.choice.selectOption('shared')
  await first.name.fill('资料/图片')
  await first.save()
  await pick('/实验/research')
  await page.locator('.blank h2').waitFor()
  const second = await attachmentSettings(page)
  assert.equal(await second.choice.inputValue(), 'nested')
  assert.equal(await second.name.inputValue(), 'assets')
  await second.choice.selectOption('root')
  await second.save()
  await pick('/论文/research')
  await page.locator('.paper h1').waitFor()
  const again = await attachmentSettings(page)
  assert.equal(await again.choice.inputValue(), 'shared')
  assert.equal(await again.name.inputValue(), '资料/图片')
  const state = await page.evaluate(() => JSON.parse(sessionStorage.states)['/论文/research'])
  assert.deepEqual(state.stars, ['笔记.md'])
  assert.equal(state.last, '笔记.md')
  assert.equal(await page.evaluate(() => window.calls.filter((c) => c.action === 'create').length), 0)
})

test('opening a workspace window waits for pending favorite changes in the original window', async (t) => {
  const { page, menu } = await desktop(t)
  await page.evaluate(async () => {
    await window.znoteClose()
    window.holdWrites = true
  })
  await page.getByTitle('取消收藏').click()
  await page.waitForFunction(() => !!window.resumeWrite)
  await menu()
  await page.getByTitle('/实验/research').click()
  assert.equal(await page.evaluate(() => window.calls.some((c) => c.action === 'newWindow')), false)
  await page.evaluate(() => {
    window.holdWrites = false
    window.resumeWrite()
  })
  await page.waitForFunction(() => window.calls.some((c) => c.action === 'newWindow'))
  assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.states)['/论文/research'].stars), [])
  await page.reload()
  await page.getByTitle('收藏', { exact: true }).waitFor()
})

test('the workspace list scrolls and keeps the original space selected after failures and new windows', async (t) => {
  const { page, menu } = await desktop(t)
  await menu()
  const list = page.locator('.workspaces')
  await page.getByText('笔记空间', { exact: true }).waitFor()
  const current = page.locator('.workspace-open[aria-current]')
  assert.equal(await current.getAttribute('title'), '/论文/research')
  assert.equal(await list.locator('.workspace').count(), 10)
  assert.ok(
    await list.evaluate((el) => {
      const menu = el.closest('.menu')
      const r = menu.getBoundingClientRect()
      return (
        r.top >= 0 &&
        r.bottom <= innerHeight &&
        r.left >= 0 &&
        r.right <= innerWidth &&
        el.scrollWidth <= el.clientWidth &&
        el.scrollHeight > el.clientHeight &&
        el.clientHeight % el.firstElementChild.clientHeight === 0
      )
    }),
  )
  await list.locator('.workspace-open').last().scrollIntoViewIfNeeded()
  assert.ok(await list.evaluate((el) => el.scrollTop > 0))
  await list.getByTitle('/已移动/文献综述').click()
  await page.locator('.toast', { hasText: '无法打开这个目录' }).waitFor()
  assert.equal(await page.locator('.paper h1').textContent(), '研究计划')
  await menu()
  await page.getByRole('button', { name: '从笔记空间中移除 /已移动/文献综述' }).click()
  await list.getByTitle('/已移动/文献综述').waitFor({ state: 'detached' })
  await list.getByTitle('/实验/research').click()
  await menu()
  assert.equal(await current.getAttribute('title'), '/论文/research')
  assert.equal(await list.locator('.workspace-open').first().getAttribute('title'), '/论文/research')
  await list.getByTitle('/论文/research').click()
  await page.locator('.paper h1').waitFor()
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls.filter((c) => ['workspace', 'newWindow', 'forget'].includes(c.action)),
    ),
    [
      { action: 'newWindow', path: '/已移动/文献综述', token: '1' },
      { action: 'forget', path: '/已移动/文献综述', token: '1' },
      { action: 'newWindow', path: '/实验/research', token: '1' },
    ],
  )
})

test('failed save keeps the current folder and blocks restart until edits are safe', async (t) => {
  const { page, menu, pick } = await desktop(t)
  await page.evaluate(() => (window.failSave = true))
  await page.locator('.paper h1').click()
  await page.keyboard.insertText('未保存')
  await menu()
  await page.getByTitle('/实验/research').click()
  await page.waitForFunction(() => window.calls.some((c) => c.action === 'newWindow'))
  await pick('/实验/research')
  await page.waitForFunction(() => window.calls.some((c) => c.action === 'write'))
  assert.equal(await page.evaluate(() => window.znoteClose()), false)
  assert.equal(await page.evaluate(() => window.calls.some((c) => c.action === 'pick')), false)
  assert.ok((await page.locator('.paper h1').textContent()).includes('未保存'))
  assert.equal(await page.locator('.work').evaluate((el) => el.inert), false)
  await page.evaluate(() => (window.failSave = false))
  await pick('/实验/research')
  await page.waitForFunction(() => window.calls.some((c) => c.action === 'pick'))
  assert.ok(
    await page.evaluate(() =>
      window.calls
        .filter((c) => c.action === 'write')
        .at(-1)
        .text.includes('未保存'),
    ),
  )
})

test('automatic updates off keeps checks, downloads and restart under user control', async (t) => {
  const { page, updates } = await desktop(t)
  await page.clock.fastForward(5000)
  await updates()
  const toggle = page.getByRole('switch', { name: '自动更新' })
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  assert.ok(!(await page.evaluate(() => window.calls.some((c) => c.action === 'checkUpdate'))))
  await page.getByText('检查更新', { exact: true }).click()
  await page.locator('.update-status.available').waitFor()
  assert.ok(!(await page.evaluate(() => window.calls.some((c) => c.action === 'downloadUpdate'))))
  await page.getByText('下载更新', { exact: true }).click()
  await page.locator('.update-status.ready').waitFor()
  assert.ok(!(await page.evaluate(() => window.calls.some((c) => c.action === 'installUpdate'))))
  await page.getByText('重启并更新', { exact: true }).click()
  await page.waitForFunction(() => window.calls.some((c) => c.action === 'installUpdate'))
})

test('automatic download can be cancelled and a stale reply cannot start an update', async (t) => {
  const { page, updates } = await desktop(t, true)
  await page.evaluate(() => (window.hold = true))
  await page.clock.fastForward(3000)
  await page.waitForFunction(() => !!window.releaseDownload)
  await updates()
  const toggle = page.getByRole('switch', { name: '自动更新' })
  const notice = page.getByText('关闭自动更新会取消本次更新。')
  await notice.waitFor()
  await toggle.click()
  await page.locator('.auto-update[aria-checked=false]').waitFor()
  assert.equal(await notice.count(), 0)
  await page.evaluate(() => {
    window.releaseDownload(true)
    window.hold = false
  })
  await page.clock.fastForward(86400000)
  assert.equal(await page.locator('.update-ready').count(), 0)
  assert.equal(await page.evaluate(() => window.calls.filter((c) => c.action === 'checkUpdate').length), 1)
  await toggle.click()
  await page.locator('.update-status.ready').waitFor()
  await notice.waitFor()
  await page.getByRole('button', { name: '返回笔记' }).click()
  await page.getByRole('button', { name: '新版已就绪' }).click()
  assert.ok(
    await page
      .locator('.update-status.ready')
      .evaluate((el) => el.getBoundingClientRect().bottom < innerHeight),
  )
  await toggle.click()
  await page.locator('.auto-update[aria-checked=false]').waitFor()
  assert.equal(await page.locator('.update-ready').count(), 0)
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter((c) => c.action === 'setUpdates').map((c) => c.enabled)),
    [false, true, false],
  )
})

test('successful checks survive restart and run again the following day', async (t) => {
  const { page, updates } = await desktop(t, true)
  await page.evaluate(() => (window.latest = ''))
  await page.clock.fastForward(3000)
  await updates()
  await page.locator('.update-status.current').waitFor()
  assert.ok(
    await page
      .locator('.updates > p')
      .evaluate((el) => el.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight))),
  )
  await page.reload()
  await page.locator('.paper h1').waitFor()
  await page.clock.fastForward(5 * 60 * 1000)
  assert.ok(!(await page.evaluate(() => window.calls.some((c) => c.action === 'checkUpdate'))))
  await page.clock.fastForward(86400000)
  await page.locator('.update-ready').waitFor()
  assert.equal(await page.evaluate(() => window.calls.filter((c) => c.action === 'checkUpdate').length), 1)
})

async function fileMenu(t) {
  const { page } = await desktop(t)
  await page.evaluate(() => {
    window.entries = {
      '': [
        { path: '笔记.md', dir: false },
        { path: '笔记 副本.md', dir: false },
        { path: '插图.png', dir: false },
        { path: '资料', dir: true },
        { path: '资料库', dir: true },
      ],
      资料: [{ path: '资料/文献.md', dir: false }],
      资料库: [],
    }
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const file = (path) => page.locator('.root-files .file[title="' + path + '"]')
  const right = (path) => file(path).click({ button: 'right' })
  const choose = (name) => page.locator('.menu.fixed').getByRole('button', { name, exact: true }).click()
  const calls = (action) => page.evaluate((action) => window.calls.filter((c) => c.action === action), action)
  await button('刷新目录').click()
  await file('资料库').waitFor()
  return { page, button, file, right, choose, calls }
}

test('right-click trash can be cancelled and only clears the active note after a successful save and recycle', async (t) => {
  const { page, button, file, right, choose, calls } = await fileMenu(t)
  await right('笔记.md')
  await choose('删除')
  assert.equal(await page.locator('dialog .item-path').textContent(), 'research/笔记.md')
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.equal((await calls('trash')).length, 0)
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.insertText('最后一笔')
  await page.locator('.favorites .file').click({ button: 'right' })
  await choose('删除')
  await button('移到废纸篓').click()
  await file('笔记.md').waitFor({ state: 'detached' })
  await page.locator('main .blank').waitFor()
  assert.equal(await page.locator('.favorites .file').count(), 0)
  const [request] = await calls('trash')
  assert.equal(request.path, '笔记.md')
  assert.equal(request.version, '2')
  assert.ok((await calls('write'))[0].text.includes('最后一笔'))
  const saved = (await calls('saveWorkspace')).map((r) => r.state)
  assert.equal(saved.at(-1).last, '')
  assert.ok(saved.some((s) => s.stars?.length === 0))
  assert.ok(await file('笔记 副本.md').isVisible())
})

test('deleting the active note immediately after restart selects the other restored tab', async (t) => {
  const { page, button, file, right, choose } = await fileMenu(t)
  await file('笔记 副本.md').click()
  await page.locator('.current-crumb b', { hasText: '笔记 副本.md' }).waitFor()
  await file('笔记.md').click()
  await page.locator('.current-crumb b', { hasText: '笔记.md' }).waitFor()
  await page.reload()
  await page.getByRole('tab', { name: '笔记 副本.md' }).waitFor()
  await page.evaluate(() => {
    window.entries = {
      '': [
        { path: '笔记.md', dir: false },
        { path: '笔记 副本.md', dir: false },
      ],
    }
  })
  await right('笔记.md')
  await choose('删除')
  await button('移到废纸篓').click()
  await page.getByRole('tab', { name: '笔记 副本.md', selected: true }).waitFor()
  assert.equal(await page.getByRole('tab').count(), 1)
  assert.equal(await page.locator('.current-crumb b').textContent(), '笔记 副本.md')
})

test('a save conflict or a failed recycle keeps the note, its unsaved text and the tree intact', async (t) => {
  const { page, button, file, right, choose, calls } = await fileMenu(t)
  await page.evaluate(() => {
    window.failSave = true
  })
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.insertText('保留修改')
  await right('笔记.md')
  await choose('删除')
  await button('移到废纸篓').click()
  await page.locator('.problem').waitFor()
  assert.equal((await calls('trash')).length, 0)
  assert.ok((await page.locator('.ProseMirror').innerText()).includes('保留修改'))
  await page.evaluate(() => {
    window.failSave = false
    window.failFileAction = true
  })
  await right('笔记.md')
  await choose('删除')
  await button('移到废纸篓').click()
  await page.getByRole('alert').waitFor()
  assert.equal(await page.getByRole('alert').textContent(), '文件被占用')
  await button('取消').click()
  assert.ok(await file('笔记.md').isVisible())
  assert.equal(await page.locator('.current-crumb b').textContent(), '笔记.md')
  assert.ok(await page.locator('.favorites .file').isVisible())
})

test('moving and trashing a whole branch updates favorites and history without touching similarly named folders', async (t) => {
  const { page, button, file, right, choose, calls } = await fileMenu(t)
  await file('资料').click()
  await file('资料/文献.md').click()
  await page.locator('.top [aria-label="收藏"]').click()
  await right('资料')
  await choose('移动到…')
  await page.locator('dialog button[title="资料库"]').waitFor()
  assert.equal(await page.locator('dialog button[title="资料"]').count(), 0)
  assert.ok(await button('移到这里').isDisabled())
  await page.locator('dialog button[title="资料库"]').click()
  await button('移到这里').click()
  const moved = '资料库/资料/文献.md'
  await page.locator('.crumbs[title="' + moved + '"]').waitFor()
  assert.equal((await calls('move'))[0].destination, '资料库/资料')
  await page.locator('.favorites .file[title="' + moved + '"]').waitFor()
  await page.locator('.top [aria-label^="后退"]').click()
  await page.locator('.crumbs[title="笔记.md"]').waitFor()
  await page.locator('.top [aria-label^="前进"]').click()
  await page.locator('.crumbs[title="' + moved + '"]').waitFor()
  await right('资料库/资料')
  await choose('删除')
  assert.match(await page.locator('dialog').textContent(), /所有内容/)
  await button('移到废纸篓').click()
  await page.locator('.crumbs[title="笔记.md"]').waitFor()
  assert.equal((await calls('trash'))[0].dir, true)
  assert.equal(await page.locator('.favorites .file').count(), 1)
  assert.ok(await file('资料库').isVisible())
  assert.ok(await page.locator('.top [aria-label^="前进"]').isDisabled())
})

test('copy path, unique file copies and deleting an attachment from search act on the right-clicked file', async (t) => {
  const { page, button, file, right, choose, calls } = await fileMenu(t)
  await right('笔记.md')
  await choose('创建副本')
  await file('笔记 副本 2.md').waitFor()
  await file('插图.png').hover()
  await button('操作 插图.png').click()
  await choose('创建副本')
  await file('插图 副本.png').waitFor()
  const search = page.getByRole('textbox', { name: '搜索文件' })
  await search.fill('插图.png')
  const hit = page.locator('.matches button[title="插图.png"]')
  await hit.click({ button: 'right' })
  await choose('复制路径')
  assert.equal((await calls('copyPath'))[0].path, '插图.png')
  await hit.click({ button: 'right' })
  await choose('删除')
  await button('移到废纸篓').click()
  await page.getByText('0 个结果', { exact: true }).waitFor()
  assert.equal((await calls('trash'))[0].path, '插图.png')
  assert.equal(await page.locator('.current-crumb b').textContent(), '笔记.md')
})

async function point(locator) {
  const { x, y, width, height } = await locator.boundingBox()
  return [x + width / 2, y + height / 2]
}

async function dragFrom(page, source) {
  await source.scrollIntoViewIfNeeded()
  const [x, y] = await point(source)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 9, y, { steps: 3 })
  await page.locator('.move-badge').waitFor()
}

test('drag a note into a folder and back to root without a dialog, retaining favorites and saving edits', async (t) => {
  const { page, file, calls } = await fileMenu(t)
  await page.setViewportSize({ width: 950, height: 735 })
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.insertText('拖动前')
  await file('笔记.md').dragTo(file('资料'))
  await file('资料/笔记.md').waitFor()
  await page.locator('.crumbs[title="资料/笔记.md"]').waitFor()
  await page.locator('.favorites .file[title="资料/笔记.md"]').waitFor()
  assert.equal((await calls('move'))[0].version, '2')
  assert.ok((await calls('write'))[0].text.includes('拖动前'))
  assert.equal(await page.locator('dialog').count(), 0)
  await dragFrom(page, file('资料/笔记.md'))
  await page.locator('.drop-root').hover()
  await page.locator('.drop-root[data-drop-active]').waitFor()
  await page.mouse.up()
  await file('笔记.md').waitFor()
  await page.locator('.crumbs[title="笔记.md"]').waitFor()
  assert.equal((await calls('move')).length, 2)
  assert.equal(await page.locator('.move-badge, [data-drop-active], .drop-root, dialog').count(), 0)
})

test('dragging a folder supports hover expansion and rejects its own descendants, escape and same-parent drops', async (t) => {
  const { page, file, calls } = await fileMenu(t)
  await page.setViewportSize({ width: 940, height: 740 })
  await page.evaluate(() => {
    window.entries.资料.push({ path: '资料/子目录', dir: true })
    window.entries['资料/子目录'] = []
    window.entries.资料库.push({ path: '资料库/目标', dir: true })
    window.entries['资料库/目标'] = []
  })
  await file('资料').click()
  await file('资料').dragTo(file('资料/子目录'))
  await file('资料/文献.md').dragTo(file('资料'))
  await file('资料/文献.md').dragTo(page.locator('.ProseMirror h1'))
  assert.equal((await calls('move')).length, 0)
  assert.equal(await page.locator('.current-crumb b').textContent(), '笔记.md')
  await dragFrom(page, file('资料'))
  await file('资料库').hover()
  await page.locator('[data-drop-active][data-drop-dir="资料库"]').waitFor()
  await file('资料库/目标').waitFor()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal((await calls('move')).length, 0)
  assert.equal(await page.locator('.move-badge, [data-drop-active]').count(), 0)
  await file('资料').dragTo(file('资料库/目标'))
  await file('资料库/目标/资料').waitFor()
  assert.equal((await calls('move')).length, 1)
  assert.equal((await calls('move'))[0].dir, true)
  if ((await file('资料库/目标/资料').getAttribute('aria-expanded')) !== 'true')
    await file('资料库/目标/资料').click()
  await file('资料库/目标/资料/文献.md').click()
  await page.locator('.crumbs[title="资料库/目标/资料/文献.md"]').waitFor()
})

test('dragging from search or favorites handles failures, then moves once on retry', async (t) => {
  const { page, file, calls } = await fileMenu(t)
  await page.setViewportSize({ width: 940, height: 740 })
  await page.evaluate(() => {
    window.failFileAction = true
  })
  await page.locator('.favorites .file').dragTo(file('资料库'))
  await page.getByText('文件被占用', { exact: true }).waitFor()
  assert.equal(await page.locator('dialog').count(), 0)
  assert.ok(await file('笔记.md').isVisible())
  await page.evaluate(() => {
    window.failFileAction = false
  })
  await page.getByRole('textbox', { name: '搜索文件' }).fill('笔记.md')
  await dragFrom(page, page.locator('.matches button[title="笔记.md"]'))
  await file('资料库').hover()
  await page.mouse.up()
  await file('资料库/笔记.md').waitFor()
  assert.equal((await calls('move')).length, 2)
  assert.equal(await page.locator('.move-badge, dialog').count(), 0)
})

test('drag scrolls a long file tree and does not confuse a short click with a move', async (t) => {
  const { page, file, button, calls } = await fileMenu(t)
  await page.evaluate(() => {
    for (let i = 1; i <= 50; i++) {
      const path = '目录' + i
      window.entries[''].push({ path, dir: true })
      window.entries[path] = []
    }
  })
  await button('刷新目录').click()
  await file('目录50').waitFor()
  await file('目录1').scrollIntoViewIfNeeded()
  const [x, y] = await point(file('目录1'))
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 2, y + 1)
  await page.mouse.up()
  assert.equal(await file('目录1').getAttribute('aria-expanded'), 'true')
  assert.equal((await calls('move')).length, 0)
  await dragFrom(page, file('目录1'))
  const tree = await page.locator('.tree-scroll').boundingBox()
  await page.mouse.move(tree.x + 70, tree.y + tree.height - 3)
  await page.waitForFunction(() => document.querySelector('.tree-scroll').scrollTop > 340)
  await page.mouse.move(tree.x + 70, tree.y + tree.height / 2)
  await page.locator('[data-drop-active]').waitFor()
  const into = await page.locator('[data-drop-active]').getAttribute('data-drop-dir')
  assert.ok(into.startsWith('目录'))
  await page.mouse.up()
  await file(into + '/目录1').waitFor()
  assert.equal((await calls('move')).length, 1)
})

const mod = apple ? 'Meta+' : 'Control+'
async function newBody(page) {
  await page.keyboard.press(mod + 'n')
  await page.locator('.note-title:focus').waitFor()
  await page.keyboard.press('Enter')
  await page.locator('.ProseMirror:focus p.is-empty').waitFor()
}

test('new notes select the filename, handle collisions and follow a manual rename', async (t) => {
  const { page, by, raw, editor, save } = await setup(t)
  const title = page.getByRole('textbox', { name: '笔记标题' })
  for (const name of ['摘录', '摘录 2']) {
    await page.keyboard.press(mod + 'n')
    await page.locator('.note-title:focus').waitFor()
    assert.equal(await title.inputValue(), '未命名')
    assert.equal(await raw('旅行手记/未命名.md'), '')
    assert.equal(await page.locator('dialog').count(), 0)
    await page.keyboard.insertText('摘录')
    await page.keyboard.press('Enter')
    await page.keyboard.insertText('下一行')
    await page.locator('.current-crumb b', { hasText: name + '.md' }).waitFor()
    assert.equal(await title.inputValue(), name)
    assert.equal(await raw('旅行手记/' + name + '.md'), '下一行')
  }
  await by('更多操作').click()
  await by('重命名').click()
  await page.locator('dialog input').fill('手动命名')
  await by('确定').click()
  await page.locator('.current-crumb b', { hasText: '手动命名.md' }).waitFor()
  assert.equal(await title.inputValue(), '手动命名')
  await editor.locator('p').first().click()
  await page.keyboard.insertText('改')
  await save()
  assert.match(await raw('旅行手记/手动命名.md'), /改/)
  assert.equal(await raw('旅行手记/摘录.md'), '下一行')
})

test('editing a title repeatedly leaves Markdown, the outline and body heading styles independent', async (t) => {
  const { page, editor, by, raw, save, source } = await setup(t)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.keyboard.press(mod + 'n')
  const title = page.locator('.note-title')
  await page.locator('.note-title:focus').waitFor()
  await page.keyboard.insertText('lec3')
  await page.keyboard.press('Enter')
  await page.keyboard.type('# ')
  await page.keyboard.insertText('课程')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('正文')
  const check = async (paper, name) => {
    const size = (el) => el.evaluate((node) => parseFloat(getComputedStyle(node).fontSize))
    assert.equal(await title.inputValue(), name)
    assert.equal(await paper.locator('h1').textContent(), '课程')
    assert.equal(await paper.locator('p').textContent(), '正文')
    assert.ok((await size(title)) > (await size(paper.locator('p'))))
  }
  await check(editor, 'lec3')
  await by('文档大纲').click()
  assert.deepEqual(await page.locator('.outline > button').allTextContents(), ['课程'])
  await by('收起大纲').click()
  await save()
  assert.equal(await raw('旅行手记/lec3.md'), '# 课程\n\n正文')
  await title.fill('第 3 讲')
  await editor.locator('p').click()
  await page.getByRole('tab', { name: '第 3 讲.md' }).waitFor()
  await check(editor, '第 3 讲')
  await by('阅读预览').click()
  await check(page.locator('.preview'), '第 3 讲')
  await by('Markdown 源码').click()
  assert.deepEqual(await source.locator('.cm-line').allTextContents(), ['# 课程', '', '正文'])
  await title.fill('重命名')
  await page.keyboard.press(mod + 's')
  await page.getByRole('tab', { name: '重命名.md' }).waitFor()
  assert.equal(await raw('旅行手记/重命名.md'), '# 课程\n\n正文')
  await by('富文本编辑').click()
  await page.reload()
  await check(editor, '重命名')
  await editor.locator('h1').dblclick()
  await by('段落样式').click()
  await by('正文').click()
  await save()
  assert.equal(await raw('旅行手记/重命名.md'), '课程\n\n正文')
  await page.reload()
  await editor.locator('p').first().waitFor()
  assert.equal(await title.inputValue(), '重命名')
  assert.equal(await editor.locator('h1').count(), 0)
})

test('title input and body selections, undo and formatting stay separate in a narrow window', async (t) => {
  const { page, by, editor, raw, save } = await setup(t)
  await page.setViewportSize({ width: 840, height: 600 })
  await page.keyboard.press(mod + 'n')
  const title = page.locator('.note-title')
  await page.locator('.note-title:focus').waitFor()
  await page.keyboard.press('Backspace')
  assert.equal(await title.inputValue(), '')
  assert.equal(await editor.locator('h1').count(), 0)
  await page.keyboard.insertText('原名')
  await page.keyboard.press('Enter')
  for (const text of ['#', ' ', '章节']) await page.keyboard.insertText(text)
  await editor.locator('h1').waitFor()
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('内容')
  await save()
  await page.reload()
  const heading = editor.locator('h1')
  assert.ok(Math.abs((await heading.boundingBox()).x - (await title.boundingBox()).x) < 1)
  await heading.dblclick()
  const bar = page.getByRole('toolbar', { name: '文本格式' })
  await bar.waitFor()
  await title.click()
  await page.keyboard.press(selectAll)
  await bar.waitFor({ state: 'hidden' })
  await page.keyboard.insertText('新名')
  await page.keyboard.press(mod + 's')
  await page.getByRole('tab', { name: '新名.md' }).waitFor()
  assert.equal(await raw('旅行手记/新名.md'), '# 章节\n\n内容')
  await editor.locator('p').click()
  await page.keyboard.press(selectAll)
  await page.keyboard.press('Backspace')
  assert.equal(await title.inputValue(), '新名')
  assert.equal(await editor.locator('h1').count(), 0)
  await save()
  assert.equal(await raw('旅行手记/新名.md'), '')
  await page.keyboard.press(mod + 'z')
  await save()
  assert.equal(await raw('旅行手记/新名.md'), '# 章节\n\n内容')
  await by('更多操作').click()
  await by('重命名').click()
  await page.locator('dialog input').fill('手动修改.MARKDOWN')
  await by('确定').click()
  await page.getByRole('tab', { name: '手动修改.MARKDOWN' }).waitFor()
  assert.equal(await title.inputValue(), '手动修改')
  await title.fill('标题再改')
  await title.press('Enter')
  await page.getByRole('tab', { name: '标题再改.MARKDOWN' }).waitFor()
  assert.equal(await raw('旅行手记/标题再改.MARKDOWN'), '# 章节\n\n内容')
})

test('existing file titles preserve all body bytes and are saved on switching tabs and window close', async (t) => {
  const { page, editor, raw, by } = await setup(t)
  const original = '\uFEFF---\r\ntags: [abc]\r\n---\r\n\r\n# 独立章节\r\n\r\n正文  \r\n'
  await raw(travel, original)
  await page.reload()
  const title = page.locator('.note-title')
  assert.equal(await title.inputValue(), '京都散步计划')
  await title.fill('暂时不改')
  await title.press('Enter')
  await by('取消操作').click()
  await page.locator('.busy').waitFor({ state: 'detached' })
  assert.equal(await title.inputValue(), '京都散步计划')
  await title.fill('修改后')
  await page.keyboard.press(mod + 'n')
  await by('继续并更新链接').click()
  await page.getByRole('tab', { name: '未命名.md' }).waitFor()
  assert.equal(await raw('旅行手记/修改后.md', undefined, true), original)
  assert.match(await raw('使用指南.md'), /修改后.md/)
  await page.getByRole('tab', { name: '修改后.md' }).click()
  await editor.locator('h1').waitFor()
  await title.fill('最后一次修改')
  const closing = page.evaluate(() => window.znoteClose())
  await by('继续并更新链接').click()
  assert.equal(await closing, true)
  assert.equal(await raw('旅行手记/最后一次修改.md', undefined, true), original)
  assert.equal(await editor.locator('h1').textContent(), '独立章节')
})

test('cancelling a title, IME Enter and invalid names cannot change the body or lose the original file', async (t) => {
  const { page, editor, raw } = await setup(t)
  await newBody(page)
  await page.keyboard.insertText('原文')
  const title = page.locator('.note-title')
  await title.fill('临时')
  await title.press('Escape')
  assert.equal(await title.inputValue(), '未命名')
  await title.fill('文件')
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', { text: 'han', selectionStart: 3, selectionEnd: 3 })
  await title.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true })
  await page.waitForTimeout(900)
  assert.equal(await title.evaluate((el) => el === document.activeElement), true)
  assert.equal(await raw('旅行手记/未命名.md'), '原文')
  await client.send('Input.insertText', { text: '汉' })
  await title.press('Enter')
  await page.getByRole('tab', { name: '文件汉.md' }).waitFor()
  await title.fill('不允许/跨目录')
  await title.press('Enter')
  await page.getByText(/已保留.*文件汉/).waitFor()
  assert.equal(await title.inputValue(), '文件汉')
  assert.equal(await raw('旅行手记/文件汉.md'), '原文')
  await title.fill('')
  await title.press('Enter')
  await page.getByRole('tab', { name: '未命名.md' }).waitFor()
  assert.equal(await title.inputValue(), '未命名')
  assert.equal(await editor.locator('p').textContent(), '原文')
})

test('blank titles do not rename notes when the body begins with text, a list, a quote or a heading', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  let count = 0
  for (const [prefix, selector] of [
    ['', 'p'],
    ['- ', 'ul li p'],
    ['1. ', 'ol li p'],
    ['> ', 'blockquote p'],
    ['# ', 'h1'],
    ['## ', 'h2'],
  ]) {
    await newBody(page)
    if (prefix) await page.keyboard.type(prefix)
    await page.keyboard.insertText('内容')
    assert.equal(await editor.locator(selector).textContent(), '内容')
    await save()
    const name = ++count === 1 ? '未命名.md' : '未命名 ' + count + '.md'
    assert.equal(await page.locator('.current-crumb b').textContent(), name)
    assert.equal(await raw('旅行手记/' + name), prefix + '内容')
  }
})

test('Enter clears text styles while Shift+Enter keeps them through a save and reopen', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '<span style="color: #316ec5">**重点**</span>')
  await page.reload()
  await editor.locator('strong').evaluate((el) => {
    el.closest('.ProseMirror').focus()
    getSelection().collapse(el.firstChild, 2)
  })
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.insertText('继续')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('正文')
  async function check() {
    const paragraphs = editor.locator(':scope > p')
    await paragraphs.nth(1).waitFor()
    assert.equal(await paragraphs.first().locator('br').count(), 1)
    assert.equal(
      (await paragraphs.first().locator('[data-ink] strong').allTextContents()).join(''),
      '重点继续',
    )
    assert.equal(await paragraphs.nth(1).innerHTML(), '正文')
  }
  await check()
  await save()
  await page.reload()
  await check()
})

test('Enter resets only new typing inside styled text and in new list items', async (t) => {
  const { page, editor, raw } = await setup(t)
  await raw(travel, '**前后**\n\n1. *编号*\n\n- <u>项目</u>\n\n- [x] <mark>待办</mark>')
  await page.reload()
  for (const selector of ['strong', 'em', 'u', 'mark']) {
    await editor
      .locator(selector)
      .first()
      .evaluate(
        async (el, offset) => {
          el.closest('.ProseMirror').focus()
          const changed = new Promise((resolve) =>
            document.addEventListener('selectionchange', () => resolve(), { once: true }),
          )
          getSelection().collapse(el.firstChild, offset)
          await changed
        },
        selector === 'strong' ? 1 : 2,
      )
    if (selector === 'u') {
      const accepted = await editor.evaluate((el) =>
        el.dispatchEvent(
          new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertParagraph' }),
        ),
      )
      assert.equal(accepted, false)
    } else await page.keyboard.press('Enter')
    await page.keyboard.insertText('新')
    const next = selector === 'strong' ? 'p + p' : 'li:has(' + selector + ') + li p'
    assert.equal(await editor.locator(next).evaluate((el) => el.firstChild.nodeValue), '新')
  }
  assert.deepEqual(await editor.locator('strong').allTextContents(), ['前', '后'])
  assert.equal(await editor.locator('ol li').count(), 2)
  assert.equal(await editor.locator('ul li').count(), 4)
})

test('native line breaks keep styling and native paragraph breaks clear it after composition', async (t) => {
  const { page, editor, raw } = await setup(t)
  await raw(travel, '## <mark>标记</mark>')
  await page.reload()
  await editor.locator('mark').evaluate((el) => {
    el.closest('.ProseMirror').focus()
    getSelection().collapse(el.firstChild, 2)
  })
  const input = (inputType, isComposing = false) =>
    editor.evaluate((el, init) => el.dispatchEvent(new InputEvent('beforeinput', init)), {
      bubbles: true,
      cancelable: true,
      inputType,
      isComposing,
    })
  assert.equal(await input('insertParagraph', true), true)
  assert.equal(await input('insertLineBreak'), false)
  await page.keyboard.insertText('补充')
  assert.equal((await editor.locator('h2 mark').allTextContents()).join(''), '标记补充')
  assert.equal(await input('insertParagraph'), false)
  await page.keyboard.insertText('下一行')
  assert.equal(await editor.locator('h2 + p').innerHTML(), '下一行')
})

test('Enter inside any heading moves the suffix into a paragraph and keeps it there after reopening', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  const levels = [1, 2, 3, 4, 5, 6]
  const titles = levels.map((level) => '#'.repeat(level) + ' 标题' + level)
  await raw(travel, titles.map((title) => title + '后半段').join('\n\n'))
  await page.reload()
  for (const level of levels) {
    const heading = editor.locator('h' + level)
    await heading.evaluate((el) => {
      el.parentElement.focus()
      getSelection().collapse(el.firstChild, 3)
    })
    await page.keyboard.press('Enter')
    assert.equal(await heading.evaluate((el) => el.nextElementSibling?.tagName), 'P')
    await page.keyboard.insertText('接着写')
  }
  await save()
  assert.equal(await raw(travel), titles.map((title) => title + '\n\n接着写后半段').join('\n\n'))
  await page.reload()
  await editor.locator('h6 + p').waitFor()
  for (const level of levels) {
    assert.equal(await editor.locator('h' + level + ' + p').textContent(), '接着写后半段')
  }
})

test('splitting an H4 preserves inline formatting and can be undone in one step', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  const original = '#### case2：**内侧折线**，操作后转到case3'
  await raw(travel, original)
  await page.reload()
  const heading = editor.locator('h4')
  await heading.evaluate((el) => {
    el.parentElement.focus()
    getSelection().collapse(el.firstChild, el.firstChild.length)
  })
  await page.keyboard.press('Enter')
  assert.equal(await editor.locator('h4 + p strong').textContent(), '内侧折线')
  await page.keyboard.press(mod + 'z')
  assert.equal(await heading.textContent(), 'case2：内侧折线，操作后转到case3')
  await save()
  assert.equal(await raw(travel), original)
})

test('Shift+Enter stays in the heading and Enter replaces a selection with a paragraph break', async (t) => {
  const { page, editor, raw } = await setup(t)
  await raw(travel, '### 章节说明\n\n## 标题分隔正文')
  await page.reload()
  await editor.locator('h3').evaluate((el) => {
    el.parentElement.focus()
    getSelection().collapse(el.firstChild, 2)
  })
  await page.keyboard.press('Shift+Enter')
  assert.equal(await editor.locator('h3 br').count(), 1)
  assert.equal(await editor.locator('h3').textContent(), '章节说明')
  await editor
    .locator('h2')
    .evaluate((el) => getSelection().setBaseAndExtent(el.firstChild, 2, el.firstChild, 4))
  await page.keyboard.press('Enter')
  assert.equal(await editor.locator('h2').textContent(), '标题')
  assert.equal(await editor.locator('h2 + p').textContent(), '正文')
})

test('Enter splits a nonempty numbered item and exits on the next empty one', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '4. 前半后半')
  await page.reload()
  const items = editor.locator('ol > li > p')
  await items.first().evaluate((el) => {
    el.closest('.ProseMirror').focus()
    getSelection().collapse(el.firstChild, 2)
  })
  await page.keyboard.press('Enter')
  assert.deepEqual(await items.allTextContents(), ['前半', '后半'])
  await page.keyboard.press('Enter')
  assert.deepEqual(await items.allTextContents(), ['前半', '', '后半'])
  await page.keyboard.press(apple ? 'Meta+ArrowRight' : 'End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('末项')
  await page.keyboard.press('Enter')
  assert.deepEqual(await items.allTextContents(), ['前半', '', '后半', '末项', ''])
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('正文')
  assert.deepEqual(await items.allTextContents(), ['前半', '', '后半', '末项'])
  assert.equal(await editor.locator('ol + p').textContent(), '正文')
  await save()
  assert.equal(await raw(travel), '4. 前半\n5. \n6. 后半\n7. 末项\n\n正文')
  await page.reload()
  await editor.locator('ol + p').waitFor()
  assert.deepEqual(await items.allTextContents(), ['前半', '', '后半', '末项'])
  assert.equal(await editor.locator('ol + p').textContent(), '正文')
})

test('Enter on the first empty number removes the list and leaves the caret in body text', async (t) => {
  const { page, editor } = await setup(t)
  await newBody(page)
  await page.keyboard.type('1. ')
  await editor.locator('ol li p').waitFor()
  await page.keyboard.press('Enter')
  assert.equal(await editor.locator('ol').count(), 0)
  await page.keyboard.insertText('正文')
  assert.equal(await editor.locator(':scope > p').textContent(), '正文')
})

test('three Backspaces delete three characters and only the fourth clears the block in place', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '上一行')
  await page.reload()
  await editor.locator('p').click()
  await page.keyboard.press(apple ? 'Meta+ArrowRight' : 'End')
  const lines = ['上一行']
  for (const [marker, selector] of [
    ['》', 'blockquote p'],
    ['1. ', 'ol li p'],
    ['- ', 'ul li p'],
    ['', 'ul[data-type=taskList] li p'],
    ['#### ', 'h4'],
  ]) {
    await page.keyboard.press('Enter')
    if (marker) await page.keyboard.type(marker)
    else await page.keyboard.press(mod + 'l')
    const block = editor.locator(selector)
    await block.waitFor({ state: 'attached' })
    await page.keyboard.insertText('甲乙丙')
    for (const text of ['甲乙', '甲', '']) {
      await page.keyboard.press('Backspace')
      assert.deepEqual(await block.allTextContents(), [text], selector)
      assert.ok(await block.evaluate((el) => el.contains(getSelection().focusNode)))
    }
    await page.keyboard.press('Backspace')
    assert.deepEqual(await editor.locator(':scope > p').allTextContents(), [...lines, ''], selector)
    const next = '正文' + lines.length
    await page.keyboard.insertText(next)
    lines.push(next)
    assert.deepEqual(await editor.locator(':scope > p').allTextContents(), lines)
  }
  await save()
  assert.equal(await raw(travel), lines.join('\n\n'))
})

test('rapid Backspace repeats stop at the empty item and preserve its neighbours', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '1. 前项\n2. **甲乙丙**\n3. 后项')
  await page.reload()
  const middle = editor.locator('ol li p').nth(1)
  await middle.locator('strong').evaluate((el) => {
    el.closest('.ProseMirror').focus()
    getSelection().collapse(el.firstChild, 3)
  })
  for (let i = 0; i < 3; i++) await page.keyboard.down('Backspace')
  await page.keyboard.up('Backspace')
  assert.deepEqual(await editor.locator('ol li').allTextContents(), ['前项', '', '后项'])
  assert.ok(await middle.evaluate((el) => el.contains(getSelection().focusNode)))
  await page.keyboard.insertText('新内容')
  assert.equal(await middle.locator('strong').textContent(), '新内容')
  await save()
  assert.equal(await raw(travel), '1. 前项\n2. **新内容**\n3. 后项')
})

test('Backspace keeps adjacent blocks separate, and undo restores just the empty style', async (t) => {
  const { page, editor, raw } = await setup(t)
  await raw(travel, '> 第一段\n\n> 甲乙丙\n\n- 前一项\n\n## 甲乙丙\n\n末段')
  await page.reload()
  for (const selector of ['blockquote + blockquote p', 'ul + h2']) {
    const block = editor.locator(selector)
    await block.evaluate((el) => {
      el.closest('.ProseMirror').focus()
      getSelection().collapse(el.firstChild, 3)
    })
    for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace')
    assert.ok(
      await editor.evaluate((el) =>
        [...el.children].some(
          (n) => n.tagName === 'P' && !n.textContent && n.contains(getSelection().focusNode),
        ),
      ),
    )
    await page.keyboard.press(mod + 'z')
    assert.deepEqual(await block.allTextContents(), [''])
    await page.keyboard.insertText('新')
    assert.equal(await block.textContent(), '新')
  }
  assert.deepEqual(await editor.locator(':scope > *').allTextContents(), [
    '第一段',
    '新',
    '前一项',
    '新',
    '末段',
  ])
})

test('clearing pinyin does not delete committed text or exit a styled block', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  const text = '正文\n\n## 标题\n\n> 引用\n\n1. 列表'
  await raw(travel, text)
  await page.reload()
  const client = await page.context().newCDPSession(page)
  for (const selector of [':scope > p', 'h2', 'blockquote p', 'ol p']) {
    const block = editor.locator(selector)
    await block.evaluate((el) => {
      el.closest('.ProseMirror').focus()
      getSelection().collapse(el.firstChild, el.firstChild.length)
    })
    const original = await block.textContent()
    for (const prefix of ['h', 'ha', 'han', 'ha', 'h', '']) {
      await client.send('Input.imeSetComposition', {
        text: prefix,
        selectionStart: prefix.length,
        selectionEnd: prefix.length,
      })
      assert.equal(await block.textContent(), original + prefix)
    }
    await imeBackspace(editor)
    assert.deepEqual(await block.allTextContents(), [original], selector)
  }
  await save()
  assert.equal(await raw(travel), text)
  await page.keyboard.press('Backspace')
  assert.equal(await editor.locator('ol p').textContent(), '列')
})

// WebKit reports the key the IME already handled after compositionend.
async function imeBackspace(editor) {
  await editor.evaluate((el) => {
    el.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Backspace',
        code: 'Backspace',
        keyCode: 229,
        isComposing: false,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
}

test('cancelling one pinyin letter preserves an empty body heading until the next real Backspace', async (t) => {
  const { page, editor } = await setup(t)
  await newBody(page)
  await page.keyboard.type('# ')
  await page.locator('.ProseMirror:focus h1.is-empty').waitFor()
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', { text: 'h', selectionStart: 1, selectionEnd: 1 })
  assert.equal(await editor.locator('h1').textContent(), 'h')
  await client.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
  await imeBackspace(editor)
  assert.deepEqual(await editor.locator('h1').allTextContents(), [''])
  await page.keyboard.press('Backspace')
  assert.deepEqual(await editor.locator(':scope > p').allTextContents(), [''])
})

test('autosave skips pending pinyin and cancelling keeps the original Markdown and empty heading', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  const original = '* 正文\n\n## '
  await raw(travel, original)
  await page.reload()
  await editor.locator('h2').click()
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', { text: 'han', selectionStart: 3, selectionEnd: 3 })
  assert.equal(await editor.locator('h2').textContent(), 'han')
  await page.waitForTimeout(1000)
  assert.equal(await raw(travel), original)
  await client.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
  await imeBackspace(editor)
  await save()
  assert.equal(await raw(travel), original)
  await page.reload()
  await editor.locator('h2').click()
  await client.send('Input.imeSetComposition', { text: 'han', selectionStart: 3, selectionEnd: 3 })
  await client.send('Input.insertText', { text: '汉' })
  await page.locator('.save-text:has-text("已保存")').waitFor()
  assert.match(await raw(travel), /## 汉$/)
})

test('native Backspace after an IME commit deletes one visible character and ignores active composition', async (t) => {
  const { page, editor, raw } = await setup(t)
  await raw(travel, '上文\n\n1. 第一项\n2. ')
  await page.reload()
  const item = editor.locator('ol p').nth(1)
  await item.evaluate((el) => {
    el.closest('.ProseMirror').focus()
    getSelection().collapse(el, 0)
  })
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', { text: 'han', selectionStart: 3, selectionEnd: 3 })
  await client.send('Input.insertText', { text: '汉' })
  await page.keyboard.insertText('e\u0301👩🏽‍💻')
  const backspace = (isComposing = false) =>
    editor.evaluate(
      (el, isComposing) =>
        el.dispatchEvent(
          new InputEvent('beforeinput', {
            inputType: 'deleteContentBackward',
            bubbles: true,
            cancelable: true,
            isComposing,
          }),
        ),
      isComposing,
    )
  assert.equal(await backspace(true), true)
  assert.equal(await item.textContent(), '汉e\u0301👩🏽‍💻')
  for (const text of ['汉e\u0301', '汉', '']) {
    assert.equal(await backspace(), false)
    assert.equal(await item.textContent(), text)
  }
  assert.equal(await backspace(), false)
  await page.keyboard.insertText('正文')
  assert.deepEqual(await editor.locator(':scope > *').allTextContents(), ['上文', '第一项', '正文'])
})

test('exiting an empty numbered item is undoable and Backspace still exits', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '1. **保留**\n2. ')
  await page.reload()
  const items = editor.locator('ol > li')
  await items
    .nth(1)
    .locator('p')
    .evaluate((el) => {
      el.closest('.ProseMirror').focus()
      getSelection().collapse(el, 0)
    })
  await page.keyboard.press('Enter')
  assert.equal(await items.count(), 1)
  await page.keyboard.press(mod + 'z')
  assert.equal(await items.count(), 2)
  await page.keyboard.press('Backspace')
  await page.keyboard.insertText('正文')
  await save()
  assert.equal(await raw(travel), '1. **保留**\n\n正文')
})

test('an empty nested number exits to prose without adding a parent number', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '1. 外层\n   1. 子项')
  await page.reload()
  await editor.locator('ol ol p').evaluate((el) => {
    el.closest('.ProseMirror').focus()
    getSelection().collapse(el.firstChild, el.firstChild.length)
  })
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('正文')
  assert.equal(await editor.locator('li').count(), 2)
  assert.equal(await editor.locator(':scope > p').textContent(), '正文')
  await save()
  assert.equal(await raw(travel), '1. 外层\n   1. 子项\n\n正文')
})

test('exiting between nested numbered items preserves siblings without creating a parent number', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '1. 外层\n   1. 子项\n   2. \n   3. 同级\n2. 下一节')
  await page.reload()
  await editor
    .locator('ol ol p')
    .nth(1)
    .evaluate((el) => {
      el.closest('.ProseMirror').focus()
      getSelection().collapse(el, 0)
    })
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('正文')
  assert.equal(await editor.locator(':scope > ol > li').count(), 2)
  assert.deepEqual(await editor.locator('ol ol li').allTextContents(), ['子项', '同级'])
  assert.equal(await editor.locator('li > ol + p').textContent(), '正文')
  await save()
  await page.reload()
  await editor.locator('ol li').first().waitFor()
  assert.deepEqual(await editor.locator('p').allTextContents(), ['外层', '子项', '正文', '同级', '下一节'])
})

test('Shift+Enter keeps the list item but resets typing styles in numbered, nested, bullet and task lists', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(
    travel,
    '1. <span style="color: #316ec5">**重点**</span>\n   1. <u>子项</u>\n\n- *项目*\n\n- [x] <mark>待办</mark>',
  )
  await page.reload()
  const styles = ['strong', 'u', 'em', 'mark']
  for (const style of styles) {
    await editor.locator('li ' + style).evaluate(async (el) => {
      el.closest('.ProseMirror').focus()
      const changed = new Promise((resolve) =>
        document.addEventListener('selectionchange', () => resolve(), { once: true }),
      )
      getSelection().collapse(el.firstChild, el.firstChild.length)
      await changed
    })
    if (style === 'mark') {
      await editor.evaluate((el) =>
        el.dispatchEvent(
          new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertLineBreak' }),
        ),
      )
    } else await page.keyboard.press('Shift+Enter')
    await page.keyboard.insertText('补充')
  }
  async function check() {
    await editor.locator('li mark').first().waitFor()
    assert.equal(await editor.locator('li').count(), 4)
    assert.equal(await editor.locator('ol ol li').count(), 1)
    assert.equal(await editor.locator('input[type=checkbox]').isChecked(), true)
    assert.equal(await editor.locator('li [data-ink] strong').textContent(), '重点')
    for (const style of styles) {
      const line = editor.locator('li p:has(' + style + ')')
      assert.equal(await line.locator('br').count(), 1)
      assert.equal(await line.evaluate((el) => el.lastChild.nodeValue), '补充', style)
    }
  }
  await check()
  await save()
  await page.reload()
  await check()
})

test('a line break inside a styled list item preserves both halves and clears only new typing', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '1. **前后**\n2. **甲乙**')
  await page.reload()
  for (const [index, key] of ['Shift+Enter', mod + 'Enter'].entries()) {
    const line = editor.locator('li p').nth(index)
    await line.locator('strong').evaluate((el) => {
      el.closest('.ProseMirror').focus()
      getSelection().collapse(el.firstChild, 1)
    })
    await page.keyboard.press(key)
    await page.keyboard.insertText('补充')
    assert.equal(await line.locator('br').evaluate((el) => el.nextSibling.nodeValue), '补充', key)
  }
  await save()
  assert.deepEqual(await editor.locator('li strong').allTextContents(), ['前', '后', '甲', '乙'])
  assert.equal(await raw(travel), '1. **前**<br>补充**后**\n2. **甲**<br>补充**乙**')
})

test('Shift+Enter stays in a numbered item and Enter continues at the same nested level', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '1. 外层\n   1. 子项\n2. 下一节')
  await page.reload()
  const nested = editor.locator('ol ol > li')
  await nested.locator('p').evaluate((el) => {
    el.closest('.ProseMirror').focus()
    getSelection().collapse(el.firstChild, 1)
  })
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.insertText('换行')
  assert.equal(await nested.locator('br').count(), 1)
  assert.equal(await nested.locator('p').innerText(), '子\n换行项')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('四')
  assert.deepEqual(await nested.allTextContents(), ['子换行', '', '', '四项'])
  assert.equal(await editor.locator(':scope > ol > li').count(), 2)
  await save()
  await page.reload()
  await nested.nth(3).waitFor()
  assert.deepEqual(await nested.allTextContents(), ['子换行', '', '', '四项'])
})

test('leading and repeated Shift+Enter keep text that looks like numbering in the same item', async (t) => {
  const { page, editor, by, raw, save } = await setup(t)
  await raw(travel, '1. 内容\n2. 下项')
  await page.reload()
  await editor
    .locator('li p')
    .first()
    .evaluate((el) => {
      el.closest('.ProseMirror').focus()
      getSelection().collapse(el.firstChild, 0)
    })
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.insertText('2. ')
  await save()
  assert.equal(await raw(travel), '1. <br><br>2. 内容\n2. 下项')
  await page.reload()
  for (const view of [editor, page.locator('.preview')]) {
    await view.locator('li').first().waitFor()
    assert.deepEqual(await view.locator('ol > li').allTextContents(), ['2. 内容', '下项'])
    assert.equal(await view.locator('li br').count(), 2)
    if (view === editor) await by('阅读预览').click()
  }
})

test('native paragraph input after IME commit follows the same numbered list rules', async (t) => {
  const { page, editor, raw } = await setup(t)
  await raw(travel, '1. 第一项')
  await page.reload()
  await editor.locator('li p').evaluate((el) => {
    el.closest('.ProseMirror').focus()
    getSelection().collapse(el.firstChild, el.firstChild.length)
  })
  const input = (inputType, isComposing = false) =>
    editor.evaluate((el, init) => el.dispatchEvent(new InputEvent('beforeinput', init)), {
      bubbles: true,
      cancelable: true,
      inputType,
      isComposing,
    })
  assert.equal(await input('insertParagraph', true), true)
  assert.equal(await editor.locator('ol li').count(), 1)
  assert.equal(await input('insertLineBreak'), false)
  await page.keyboard.insertText('补充')
  assert.equal(await input('insertParagraph'), false)
  await page.keyboard.insertText('第二项')
  assert.equal(await input('insertParagraph'), false)
  assert.equal(await input('insertLineBreak'), false)
  await page.keyboard.insertText('　')
  assert.equal(await input('insertParagraph'), false)
  await page.keyboard.insertText('正文')
  assert.deepEqual(await editor.locator('ol li').allTextContents(), ['第一项补充', '第二项'])
  assert.equal(await editor.locator('ol + p').textContent(), '正文')
})

test('Mod+L toggles task checkboxes in rich text and saves standard Markdown', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await newBody(page)
  await page.keyboard.press(mod + 'l')
  const boxes = editor.locator('input[type="checkbox"]')
  assert.equal(await boxes.count(), 1)
  await page.keyboard.insertText('整理笔记')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('复习')
  await page.keyboard.press(mod + 'l')
  assert.equal(await boxes.count(), 1)
  assert.equal(await editor.locator('ul + p').textContent(), '复习')
  await page.keyboard.press(mod + 'l')
  assert.equal(await boxes.count(), 2)
  await boxes.first().check()
  await save()
  await page.locator('.busy').waitFor({ state: 'detached' })
  const name = await page.locator('.current-crumb b').textContent()
  assert.equal(await raw('旅行手记/' + name), '- [x] 整理笔记\n- [ ] 复习')
  await page.reload()
  await boxes.nth(1).waitFor()
  assert.ok(await boxes.first().isChecked())
  assert.equal(await boxes.nth(1).isChecked(), false)
})

test('hover shows the heading level in the margin in both views without moving or editing text', async (t) => {
  const { page, by, raw } = await setup(t)
  const text = '# 一\n\n## 二\n\n### 三\n\n#### 代入法\n\n##### 五\n\n###### 六\n\n正文'
  await raw(travel, text)
  await page.reload()
  const marker = (node) => node.evaluate((el) => getComputedStyle(el, '::before').content)
  for (const mode of ['rich', 'preview']) {
    if (mode === 'preview') {
      await by('阅读预览').click()
      await page.setViewportSize({ width: 760, height: 820 })
      await page.emulateMedia({ colorScheme: 'dark' })
    }
    const area = page.locator('.area.' + mode)
    const body = area.locator('p')
    for (let level = 1; level <= 6; level++) {
      const heading = area.locator('h' + level)
      await body.hover()
      assert.equal(await marker(heading), 'none')
      const box = await heading.boundingBox()
      await heading.hover()
      assert.equal(await marker(heading), '"H' + level + '"')
      assert.deepEqual(await heading.boundingBox(), box)
      const fits = await heading.evaluate((el) => {
        const label = getComputedStyle(el, '::before')
        const paper = el.closest('.paper').getBoundingClientRect()
        const right = paper.right - parseFloat(label.right)
        return right < el.getBoundingClientRect().left && right - parseFloat(label.width) >= paper.left
      })
      assert.ok(fits, mode + ' H' + level)
    }
    await body.hover()
    assert.equal(await marker(body), 'none')
    assert.equal(await marker(area.locator('h6')), 'none')
  }
  assert.equal(await raw(travel), text)
})

test('Chinese quote marker works immediately, accepts an optional space and saves standard Markdown', async (t) => {
  const { page, editor, by, save, raw } = await setup(t)
  await newBody(page)
  await page.keyboard.insertText('》')
  const quote = editor.locator('blockquote p')
  await quote.waitFor()
  await page.keyboard.press('Backspace')
  await editor.locator('p', { hasText: '》' }).waitFor()
  await page.keyboard.press('Backspace')
  await page.keyboard.insertText('》')
  await quote.waitFor()
  await page.keyboard.press('Space')
  await page.keyboard.insertText('代入法')
  assert.equal(await quote.textContent(), '代入法')
  await save()
  assert.equal(await raw('旅行手记/未命名.md'), '> 代入法')
  await by('阅读预览').click()
  assert.equal(await page.locator('.preview blockquote p').textContent(), '代入法')
  await by('富文本编辑').click()
  await page.reload()
  assert.equal(await quote.textContent(), '代入法')
})

test('Chinese quote accepts a full-width space together with text and preserves later spaces', async (t) => {
  const { page, editor } = await setup(t)
  await newBody(page)
  await page.keyboard.insertText('》')
  const quote = editor.locator('blockquote p')
  await quote.waitFor()
  await page.keyboard.insertText('\u3000第一句')
  await page.keyboard.insertText(' 第二句')
  assert.equal(await quote.textContent(), '第一句 第二句')
})

async function placeCaretAtStart(block) {
  await block.evaluate((el) => {
    el.closest('.ProseMirror').focus()
    getSelection().collapse(el.firstChild, 0)
  })
}

test('Chinese and English quote markers wrap existing text on space and preserve formatting', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  const line = '一段**加粗**文字'
  await raw(travel, [line, '中间段落', line].join('\n\n'))
  await page.reload()
  for (const [index, marker] of ['>', '》'].entries()) {
    const paragraph = editor.locator(':scope > p', { hasText: '一段' }).first()
    await placeCaretAtStart(paragraph)
    await page.keyboard.insertText(marker)
    assert.equal(await paragraph.textContent(), marker + '一段加粗文字')
    await page.keyboard.press('Space')
    assert.equal(await editor.locator('blockquote').count(), index + 1, marker)
    const quote = editor.locator('blockquote p').nth(index)
    assert.equal(await quote.textContent(), '一段加粗文字')
    assert.equal(await quote.locator('strong').textContent(), '加粗')
    await page.keyboard.insertText('原文')
    assert.equal(await quote.textContent(), '原文一段加粗文字')
  }
  await save()
  assert.equal(await raw(travel), ['> 原文' + line, '中间段落', '> 原文' + line].join('\n\n'))
  await page.reload()
  await editor.locator('blockquote p').last().waitFor()
  assert.deepEqual(await editor.locator('blockquote p').allTextContents(), Array(2).fill('原文一段加粗文字'))
})

test('Chinese quote waits for a space after IME commit and keeps existing headings intact', async (t) => {
  const { page, editor, raw } = await setup(t)
  await raw(travel, '已有正文\n\n普通段落\n\n## 原有标题')
  await page.reload()
  await placeCaretAtStart(editor.locator('p').first())
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', { text: '》', selectionStart: 1, selectionEnd: 1 })
  await client.send('Input.insertText', { text: '》' })
  assert.equal(await editor.locator('p').first().textContent(), '》已有正文')
  await page.keyboard.press('Space')
  assert.equal(await editor.locator('blockquote p').textContent(), '已有正文')
  await placeCaretAtStart(editor.locator('h2'))
  await page.keyboard.insertText('》\u3000')
  assert.equal(await editor.locator('blockquote h2').textContent(), '原有标题')
})

test('Chinese IME commits the bare marker on an empty line and preserves book titles and code', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '# 读书\n\n《原理\n\n```\n例子\n```')
  await page.reload()
  const end = async (selector) =>
    editor.locator(selector).evaluate((el) => {
      el.closest('.ProseMirror').focus()
      getSelection().collapse(el.firstChild, el.firstChild.length)
    })
  await end('code')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('》')
  assert.equal(await editor.locator('code').textContent(), '例子\n》')
  await end('p')
  await page.keyboard.insertText('》')
  assert.equal(await editor.locator('p').textContent(), '《原理》')
  await page.keyboard.press('Enter')
  const client = await page.context().newCDPSession(page)
  await client.send('Input.imeSetComposition', { text: '》', selectionStart: 1, selectionEnd: 1 })
  assert.equal(await editor.locator('blockquote').count(), 0)
  await client.send('Input.insertText', { text: '》' })
  await editor.locator('blockquote p').waitFor()
  await page.keyboard.insertText('摘录')
  await save()
  assert.equal(await raw(travel), '# 读书\n\n《原理》\n\n> 摘录\n\n```\n例子\n》\n```')
})

test('find, replace, case sensitivity, next, previous and Esc work across the three views', async (t) => {
  const { page, raw, editor, by, save } = await setup(t)
  await raw(travel, '# 示例\n\n**One** one ONE\n\n一**二**三\n')
  await page.reload()
  await editor.locator('strong').first().waitFor()
  const query = page.getByLabel('查找', { exact: true })
  const count = page.locator('.find small')
  await page.keyboard.press(mod + 'f')
  await query.fill('one')
  assert.equal(await count.textContent(), '1 / 3')
  assert.equal(await page.locator('.found').count(), 3)
  await by('上一个').click()
  assert.equal(await count.textContent(), '3 / 3')
  await by('下一个').click()
  await by('区分大小写').click()
  assert.equal(await count.textContent(), '1 / 1')
  await by('显示替换').click()
  await page.getByLabel('替换为').fill('two')
  await by('替换').click()
  assert.equal(await count.textContent(), '0 / 0')
  await by('区分大小写').click()
  await by('全部替换').click()
  await query.fill('一二三')
  assert.equal(await count.textContent(), '1 / 1')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.find,.found').count(), 0)
  await save()
  assert.match(await raw(travel), /\*\*two\*\* two two/)
  await by('Markdown 源码').click()
  await page.keyboard.press(mod + 'f')
  await query.fill('two')
  assert.equal(await count.textContent(), '1 / 3')
  await by('显示替换').click()
  await page.getByLabel('替换为').fill('$1')
  await by('全部替换').click()
  await save()
  assert.match(await raw(travel), /\*\*\$1\*\* \$1 \$1/)
  await by('阅读预览').click()
  await query.fill('$1')
  assert.equal(await count.textContent(), '1 / 3')
  assert.equal(await page.evaluate(() => CSS.highlights.get('found').size), 2)
  assert.equal(await by('显示替换').count(), 0)
  await page.keyboard.press('Escape')
  assert.equal(await page.evaluate(() => CSS.highlights.has('found')), false)
})

test('full text search highlights contexts, jumps to a later match and reuses the tab', async (t) => {
  const { page, raw, editor } = await setup(t)
  const text = '# 目录\n\n短句 检索测试。\n\n' + '重复段落。\n\n'.repeat(65) + '末段 检索测试！'
  await raw(travel, text)
  await page.reload()
  await editor.waitFor()
  await page.keyboard.press(mod + 'Shift+f')
  await page.locator('.search input:focus').fill('检索测试')
  const rows = page.locator('.matches button')
  await rows.nth(1).waitFor()
  assert.match(await rows.last().innerText(), /京都散步计划\.md[\s\S]*旅行手记[\s\S]*末段/)
  assert.equal(await rows.locator('mark').count(), 2)
  await rows.last().click()
  await editor.locator('.current-hit').waitFor()
  assert.equal(await page.locator('.find small').textContent(), '2 / 2')
  assert.ok(await page.locator('.area').evaluate((el) => el.scrollTop > 1000))
  assert.equal(await page.getByRole('tab').count(), 1)
  assert.equal(await raw(travel), text)
})

test('tabs keep undo, order, position, editing mode and active path across switches and restart', async (t) => {
  const { page, by, editor, raw } = await setup(t)
  await raw(travel, '# 原始\n\n' + '正文段落\n\n'.repeat(90))
  await page.reload()
  await editor.locator('h1').click()
  await page.keyboard.insertText('写')
  await page.locator('.area').evaluate((el) => (el.scrollTop = 960))
  await page.keyboard.press(mod + 't')
  await page.locator('.current-crumb b', { hasText: '未命名' }).waitFor()
  await by('Markdown 源码').click()
  await page.locator('.cm-content').waitFor()
  await page.keyboard.press('Control+Shift+Tab')
  await editor.waitFor()
  assert.equal(await page.locator('.area').evaluate((el) => el.scrollTop), 960)
  await editor.focus()
  await page.keyboard.press(mod + 'z')
  assert.equal(await editor.locator('h1').textContent(), '原始')
  await page.keyboard.press('Control+Tab')
  await page.locator('.cm-content').waitFor()
  const tabs = page.getByRole('tab')
  await tabs.last().dragTo(tabs.first())
  await page.waitForFunction(() => document.querySelector('[role=tab]').textContent.includes('未命名'))
  await page.reload()
  await page.locator('.cm-content').waitFor()
  assert.equal(await tabs.count(), 2)
  assert.equal(await tabs.first().getAttribute('aria-selected'), 'true')
  await page.keyboard.press(mod + 'w')
  await editor.waitFor()
  assert.equal(await tabs.count(), 1)
})

test('closing a tab with a failed save keeps the editor and its unsaved text', async (t) => {
  const { page } = await desktop(t)
  await page.evaluate(() => (window.failSave = true))
  await page.locator('.paper h1').click()
  await page.keyboard.insertText('重要')
  await page.keyboard.press(mod + 'w')
  await page.locator('.problem').waitFor()
  assert.match(await page.locator('.paper').innerText(), /重要/)
  assert.equal(await page.getByRole('tab').count(), 1)
  assert.equal(await page.evaluate(() => window.znoteClose()), false)
})

test('external edits refresh clean notes and the tree but preserve conflicting text', async (t) => {
  const { page, raw, editor } = await setup(t)
  await raw(travel, '# 新内容')
  await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('我的笔记')
    await dir.getFileHandle('新增.md', { create: true })
    window.dispatchEvent(new Event('znote:changed'))
  })
  await page.locator('.root-files [title="新增.md"]').waitFor()
  await editor.locator('h1', { hasText: '新内容' }).waitFor()
  await editor.locator('h1').click()
  await page.keyboard.insertText('本地')
  await raw(travel, '外部')
  await page.evaluate(() => window.dispatchEvent(new Event('znote:changed')))
  await page.locator('.problem').waitFor()
  assert.match(await editor.innerText(), /本地/)
  assert.equal(await raw(travel), '外部')
})

test('rename updates incoming links only after explicit approval and leaves examples intact', async (t) => {
  const { page, by, raw } = await setup(t)
  const file = '旅行手记/行李清单.md'
  const rename = async () => {
    await page.locator('.root-files [title="' + file + '"]').click({ button: 'right' })
    await by('重命名').click()
    await page.locator('dialog input').fill('收拾 行李')
    await by('确定').click()
  }
  await rename()
  await by('取消操作').click()
  await page.keyboard.press('Escape')
  assert.match(await raw(travel), /\(行李清单.md\)/)
  await rename()
  await by('继续并更新链接').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.match(await raw(travel), /\(收拾%20行李.md\)/)
  assert.equal(await page.locator('.paper a').first().getAttribute('href'), '收拾%20行李.md')
})

test('printing and PDF export use an isolated, paginated preview with decoded local images', async (t) => {
  const { page, by, raw } = await setup(t)
  const text = await raw(travel)
  await raw(
    travel,
    text +
      '\n\n|项目|值|\n|---|---|\n|入场|$2^{n+1}$|\n\n```js\nlet code = 1\n```\n\n' +
      '```mermaid\nflowchart LR\n日出 --> 日落\n```\n\n' +
      '段落\n\n'.repeat(80),
  )
  await page.reload()
  await page.locator('.paper table').waitFor()
  await by('Markdown 源码').click()
  await page.evaluate(() => {
    window.print = () => {
      window.copy = document.querySelector('#print-note').cloneNode(true)
    }
  })
  for (const label of ['打印', '导出 PDF']) {
    await by('更多操作').click()
    await by(label).click()
    await page.waitForFunction(() => window.copy)
    await page.evaluate(() => {
      document.body.append(window.copy)
      window.copy = null
    })
    await page.emulateMedia({ media: 'print' })
    await page
      .locator('#print-note img')
      .evaluateAll((images) => Promise.all(images.map((el) => el.decode())))
    assert.match(await diagramSVG(page.locator('#print-note .diagram img')), /日出/)
    assert.equal(await page.locator('#print-note .diagram pre').isVisible(), false)
    assert.equal(await page.locator('#root').isVisible(), false)
    for (const el of ['h1', 'table', 'td .formula .katex', 'pre', 'mark', 'img', 'span[style]', 'ol,ul'])
      assert.ok(await page.locator('#print-note').locator(el).first().isVisible(), el)
    const pdf = await page.pdf({ printBackground: true })
    assert.ok((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length > 1)
    await page.emulateMedia({ media: 'screen' })
    await page.evaluate(() => document.querySelector('#print-note').remove())
  }
})

test('reopening a tab restores its own caret, with scroll and mode saved outside Markdown', async (t) => {
  const { page, editor, raw, by, save } = await setup(t)
  const original = '# 开头\n\n' + Array.from({ length: 90 }, (_, i) => '长文第' + i + '段').join('\n\n')
  await raw(travel, original)
  await page.reload()
  await editor
    .locator('p')
    .nth(34)
    .evaluate((el) => {
      el.scrollIntoView({ block: 'center' })
      el.parentElement.focus()
      getSelection().collapse(el.firstChild, 2)
    })
  const scroll = await page.locator('.area').evaluate((el) => el.scrollTop)
  await page.evaluate(() => window.znoteClose())
  await page.reload()
  await editor.waitFor()
  assert.ok(Math.abs((await page.locator('.area').evaluate((el) => el.scrollTop)) - scroll) < 3)
  await editor.focus()
  await page.keyboard.insertText('插入')
  await save()
  assert.equal(await raw(travel), original.replace('长文第34段', '长文插入第34段'))
  await by('Markdown 源码').click()
  await page.waitForFunction(() => document.querySelector('.cm-scroller').scrollTop > 500)
  await page.locator('.cm-content').click()
  await page.evaluate(() => window.znoteClose())
  await page.reload()
  await page.waitForFunction(() => document.querySelector('.cm-scroller')?.scrollTop > 500)
  await by('阅读预览').click()
  await page.waitForFunction(() => document.querySelector('.preview')?.scrollTop > 500)
})

test('split groups keep independent modes and positions, resize, restore and merge', async (t) => {
  const { page, by, raw } = await setup(t)
  const tree = (name) => page.locator('.root-files .file[title="旅行手记/' + name + '.md"]')
  const panels = page.locator('.pane')
  const tab = (name) => page.getByRole('tab', { name: name + '.md', exact: true })
  await tree('行李清单').click({ button: 'right' })
  await by('在右侧分屏打开').click()
  await tab('行李清单').waitFor()
  assert.equal(await panels.count(), 2)
  await panels.last().getByRole('button', { name: 'Markdown 源码' }).click()
  await page.locator('.cm-content').waitFor()
  await tree('奈良一日游').click()
  await tab('奈良一日游').click({ button: 'right' })
  await by('向下分屏').click()
  await page.locator('.divider.y').waitFor()
  assert.equal(await panels.count(), 3)
  const divider = await page.locator('.divider.x').boundingBox()
  await page.mouse.move(divider.x + 4, divider.y + 70)
  await page.mouse.down()
  await page.mouse.move(divider.x - 60, divider.y + 70, { steps: 4 })
  await page.mouse.up()
  const sizes = async () => Promise.all([0, 1, 2].map((i) => panels.nth(i).boundingBox()))
  const [left, right, bottom] = await sizes()
  assert.ok(left.width < right.width && left.height > right.height)
  assert.ok(right.y < bottom.y && right.x === bottom.x)
  await panels.last().locator('.paper h1').click()
  await page.keyboard.insertText('分屏写作')
  await panels
    .first()
    .locator('.area')
    .click({ position: { x: 8, y: 8 } })
  await page.locator('.current-crumb b', { hasText: '京都散步计划' }).waitFor()
  await panels
    .first()
    .locator('.area')
    .evaluate((el) => (el.scrollTop = 310))
  await panels
    .nth(1)
    .locator('.area')
    .click({ position: { x: 10, y: 10 } })
  await page.locator('.current-crumb b', { hasText: '行李清单' }).waitFor()
  await page.evaluate(() => window.znoteClose())
  assert.match(await raw('旅行手记/奈良一日游.md'), /分屏写作/)
  await page.reload()
  await panels.nth(1).locator('.cm-content').waitFor()
  await panels
    .first()
    .locator('.paper img[src]')
    .evaluate((el) => el.decode())
  assert.deepEqual(await sizes(), [left, right, bottom])
  assert.equal(
    await panels
      .first()
      .locator('.area')
      .evaluate((el) => el.scrollTop),
    310,
  )
  assert.equal(await panels.nth(1).evaluate((el) => el.classList.contains('focused')), true)
  await tab('行李清单').click({ button: 'right' })
  await by('合并全部分屏').click()
  assert.equal(await panels.count(), 1)
  assert.equal(await page.getByRole('tab').count(), 3)
  await page.locator('.cm-content').waitFor()
})

test('dragging tabs to a pane edge or its center splits and reunites without editing text', async (t) => {
  const { page, by, raw } = await setup(t)
  const before = await raw(travel)
  const tabs = page.getByRole('tab')
  await tabs.first().click({ button: 'right' })
  await by('向左分屏').click()
  await by('关闭空白分屏').waitFor()
  await page.locator('.root-files .file[title="旅行手记/行李清单.md"]').click()
  await page.locator('.pane.focused h1').waitFor()
  assert.equal(await tabs.count(), 2)
  await tabs.first().dragTo(page.locator('.area').last())
  await page.waitForFunction(() => document.querySelectorAll('.pane').length === 1)
  await tabs.last().dragTo(page.locator('.area'), { targetPosition: { x: 120, y: 12 } })
  await page.locator('.divider.y').waitFor()
  assert.equal(await page.locator('.pane').count(), 2)
  await page.keyboard.press(mod + 'w')
  await page.waitForFunction(() => document.querySelectorAll('.pane').length === 1)
  assert.equal(await raw(travel), before)
})

async function editImage(page, img = page.locator('.paper img[src]').first()) {
  await img.evaluate((el) => el.decode())
  await img.click({ button: 'right' })
  await page.locator('.image-menu').getByText('编辑图片').click()
  const canvas = page.locator('dialog canvas')
  await canvas.waitFor()
  return canvas
}

async function markImage(page, canvas, tool, from = [0.15, 0.25], to = [0.7, 0.7]) {
  await page.locator('dialog').getByRole('button', { name: tool, exact: true }).click()
  const box = await canvas.boundingBox()
  await page.mouse.move(box.x + from[0] * box.width, box.y + from[1] * box.height)
  await page.mouse.down()
  await page.mouse.move(box.x + to[0] * box.width, box.y + to[1] * box.height, { steps: 5 })
  await page.mouse.up()
}

async function pictureFile(page, name = '京都秋色.jpg') {
  return page.evaluate(async (name) => {
    const dir = await (
      await (await navigator.storage.getDirectory()).getDirectoryHandle('我的笔记')
    ).getDirectoryHandle('旅行手记')
    const list = []
    for await (const key of dir.keys()) list.push(key)
    const file = await (await dir.getFileHandle(name)).getFile()
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())))
    return {
      hash,
      paths: list.sort(),
      header: Array.from(new Uint8Array(await file.slice(0, 3).arrayBuffer())),
    }
  }, name)
}

test('picture tools draw into the original JPEG, support undo and redo, and leave Markdown intact', async (t) => {
  const { page, by, raw } = await setup(t)
  const before = await pictureFile(page)
  const text = await raw(travel)
  const canvas = await editImage(page)
  const size = () => canvas.evaluate((el) => [el.width, el.height])
  const original = await size()
  const sample = () =>
    canvas.evaluate((el) => {
      const ctx = el.getContext('2d')
      return Array.from(
        ctx.getImageData(Math.floor(el.width * 0.5), Math.floor(el.height * 0.5), 14, 14).data,
      )
    })
  const pixels = await sample()
  await markImage(page, canvas, '马赛克', [0.2, 0.5], [0.8, 0.5])
  const covered = await sample()
  assert.notDeepEqual(covered, pixels)
  await by('撤销').click()
  assert.deepEqual(await sample(), pixels)
  await by('重做').click()
  assert.deepEqual(await sample(), covered)
  for (const tool of ['方框', '圆框', '箭头', '画笔']) await markImage(page, canvas, tool)
  await by('文字').click()
  await canvas.click()
  await page.getByLabel('图片文字').fill('中文标记')
  await by('添加文字').click()
  assert.notDeepEqual(await sample(), covered)
  await markImage(page, canvas, '裁剪', [0.1, 0.1], [0.8, 0.7])
  const cropped = await size()
  assert.ok(Math.abs(cropped[0] / original[0] - 0.7) < 0.015)
  assert.ok(Math.abs(cropped[1] / original[1] - 0.6) < 0.015)
  await by('顺时针旋转').click()
  assert.deepEqual(await size(), [cropped[1], cropped[0]])
  await by('撤销').click()
  assert.deepEqual(await size(), cropped)
  assert.deepEqual(await pictureFile(page), before)
  await by('保存到原图').click()
  await canvas.waitFor({ state: 'detached' })
  const after = await pictureFile(page)
  assert.deepEqual(after.paths, before.paths)
  assert.notDeepEqual(after.hash, before.hash)
  assert.deepEqual(after.header, [255, 216, 255])
  await page.waitForFunction((w) => document.querySelector('.paper img')?.naturalWidth === w, cropped[0])
  assert.equal(await raw(travel), text)
  await page.reload()
  await page.waitForFunction((w) => document.querySelector('.paper img')?.naturalWidth === w, cropped[0])
})

test('picture menu edits a shared PNG in preview, refreshes both panes and handles cancellation and conflicts', async (t) => {
  const { page, by, raw } = await setup(t)
  const note = '旅行手记/行李清单.md'
  const name = '图 1.png'
  await page.evaluate(async (name) => {
    const dir = await (
      await (await navigator.storage.getDirectory()).getDirectoryHandle('我的笔记')
    ).getDirectoryHandle('旅行手记')
    const el = document.createElement('canvas')
    el.width = 360
    el.height = 240
    el.getContext('2d').fillRect(0, 0, 200, 120)
    const file = await dir.getFileHandle(name, { create: true })
    const writer = await file.createWritable()
    await writer.write(await new Promise((resolve) => el.toBlob(resolve)))
    await writer.close()
  }, name)
  const before = await pictureFile(page, name)
  const markdown = '# 笔记\n\n![图](图%201.png)'
  const html = '# 另一篇\n\n<img src="图%201.png" width="220" alt="原图">'
  await raw(travel, markdown)
  await raw(note, html)
  await page.reload()
  await page.locator('.root-files .file[title="' + note + '"]').click({ button: 'right' })
  await by('在下方分屏打开').click()
  await page.locator('.pane').nth(1).getByRole('button', { name: '阅读预览' }).click()
  const preview = page.locator('.preview img')
  await preview.click({ button: 'right' })
  await by('查看大图').click()
  await page.locator('dialog img').click()
  await page.keyboard.press('Escape')
  const canvas = await editImage(page, preview)
  await by('顺时针旋转').click()
  await by('取消').click()
  assert.deepEqual(await pictureFile(page, name), before)
  await editImage(page, preview)
  await by('顺时针旋转').click()
  await by('保存到原图').click()
  await canvas.waitFor({ state: 'detached' })
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('.paper img[src]')].filter((img) => img.naturalWidth === 240).length ===
      2,
  )
  const after = await pictureFile(page, name)
  assert.deepEqual(after.paths, before.paths)
  assert.deepEqual(after.header, [137, 80, 78])
  assert.notDeepEqual(after.hash, before.hash)
  assert.equal(await raw(note), html)
  assert.equal(await raw(travel), markdown)
  await editImage(page, preview)
  await by('顺时针旋转').click()
  await raw('旅行手记/' + name, 'external')
  await by('保存到原图').click()
  await page.locator('dialog [role=alert]').filter({ hasText: '其他程序修改' }).waitFor()
  assert.equal(await raw('旅行手记/' + name), 'external')
  assert.equal(await page.evaluate(() => window.znoteClose()), false)
  await by('取消').click()
})

test('split keyboard switching moves the caret and each pane owns its undo and search', async (t) => {
  const { page, by, raw } = await setup(t)
  const second = '旅行手记/行李清单.md'
  const tree = page.locator('.root-files .file[title="' + second + '"]')
  await tree.click({ button: 'right' })
  await by('在右侧分屏打开').click()
  const left = page.locator('.pane').first(),
    right = page.locator('.pane').nth(1)
  await right.locator('h1').click()
  await page.keyboard.insertText('右侧')
  await page.keyboard.press('Control+Shift+Tab')
  await left.locator('.ProseMirror:focus').waitFor()
  await page.keyboard.insertText('左侧')
  await page.keyboard.press('Control+Tab')
  await right.locator('.ProseMirror:focus').waitFor()
  await page.keyboard.press(mod + 'z')
  await page.keyboard.press(mod + 'f')
  await right.locator('.find input').first().fill('清单')
  await right.locator('.find small').filter({ hasText: '1 / 1' }).waitFor()
  await left.locator('h1').click()
  assert.equal(await page.locator('.find').count(), 0)
  await page.evaluate(() => window.znoteClose())
  assert.match(await raw(travel), /左侧/)
  assert.doesNotMatch(await raw(second), /左侧|右侧/)
})

test('picture tab has the custom context menu and refreshes its source after saving', async (t) => {
  const { page, by } = await setup(t)
  await page.locator('.root-files .file[title="旅行手记/京都秋色.jpg"]').click()
  const photo = page.locator('.photo img')
  await photo.evaluate((el) => el.decode())
  const w = await photo.evaluate((el) => el.naturalWidth)
  await photo.click({ button: 'right' })
  await by('复制图片').waitFor()
  await by('复制路径').waitFor()
  await page.keyboard.press('Escape')
  const canvas = await editImage(page, photo)
  await by('顺时针旋转').click()
  await by('保存到原图').click()
  await canvas.waitFor({ state: 'detached' })
  await page.waitForFunction((w) => document.querySelector('.photo img')?.naturalHeight === w, w)
  await page.getByRole('tab', { name: '京都散步计划.md' }).click()
  await page.waitForFunction((w) => document.querySelector('.paper img[src]')?.naturalHeight === w, w)
})

test('a new note finishes saving and receives a title after switching panes', async (t) => {
  const { page, by, raw } = await setup(t)
  await page.getByRole('tab').click({ button: 'right' })
  await by('向右分屏').click()
  await by('关闭空白分屏').waitFor()
  await page.keyboard.press(mod + 't')
  await page.locator('.pane.focused .note-title:focus').waitFor()
  await page.keyboard.insertText('跨栏写作')
  await page.locator('.pane').first().locator('h1').click()
  await page.getByRole('tab', { name: '跨栏写作.md' }).waitFor()
  assert.equal(await raw('跨栏写作.md'), '')
  assert.equal(await page.locator('.current-crumb b').textContent(), '京都散步计划.md')
})

test('a failed write in a background pane keeps its tab open and blocks closing the window', async (t) => {
  const { page } = await desktop(t)
  await page.locator('.tab').click({ button: 'right' })
  await page.getByText('向上分屏', { exact: true }).click()
  await page.locator('.pane.focused .blank').waitFor()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('znote:open', { detail: ['/tmp/对照.md'] })))
  await page.getByRole('tab', { name: '对照.md' }).waitFor()
  await page.evaluate(() => (window.failSave = true))
  await page.locator('.pane').last().locator('h1').click()
  await page.keyboard.insertText('暂未写入')
  await page.locator('.pane').first().locator('h1').click()
  assert.equal(await page.evaluate(() => window.znoteClose()), false)
  await page.locator('.pane.focused .problem').waitFor()
  await page.keyboard.press(mod + 'w')
  await page.locator('.pane.focused .problem').waitFor()
  assert.equal(await page.getByRole('tab').count(), 2)
  assert.match(await page.locator('.pane.focused h1').textContent(), /暂未写入/)
})

test('a single split preview slides across pane boundaries and releases on the last target', async (t) => {
  const { page, by, raw } = await setup(t)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const original = await raw(travel)
  const file = (name) => page.locator('.root-files .file[title="旅行手记/' + name + '.md"]')
  await file('行李清单').click({ button: 'right' })
  await by('在右侧分屏打开').click()
  await page.locator('.divider.x').waitFor()
  await file('奈良一日游').click()
  const source = page.getByRole('tab', { name: '奈良一日游.md' })
  const preview = page.locator('.split-preview')
  await preview.evaluate((el) => {
    window.motion = []
    el.addEventListener('transitionrun', (e) => {
      if (!e.pseudoElement) window.motion.push(e.propertyName)
    })
  })
  const [x, y] = await point(source)
  const left = await page.locator('.work').first().boundingBox()
  const right = await page.locator('.work').last().boundingBox()
  const target = (side) => page.locator('.split-preview[data-drop="' + side + '"]').waitFor()
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 13, y, { steps: 3 })
  await page.mouse.move(left.x + left.width - 38, left.y + left.height / 2, { steps: 4 })
  await target('right')
  await page.waitForFunction(() => window.motion.includes('opacity'))
  await page.mouse.move(left.x + left.width / 2, left.y + left.height - 28)
  await target('bottom')
  await page.waitForFunction(() => window.motion.includes('transform'))
  await page.mouse.move(right.x + 32, right.y + right.height / 2)
  await target('left')
  await preview.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  const box = await preview.boundingBox()
  assert.ok(Math.abs(box.x - right.x) < 1 && Math.abs(box.width - right.width / 2) < 1)
  assert.equal(await page.locator('.pane').count(), 2)
  await page.mouse.move(right.x + right.width / 2, right.y + 10)
  await page.mouse.up()
  await page.locator('.divider.y').waitFor()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.split-preview')).opacity === '0')
  assert.equal(await page.locator('.pane').count(), 3)
  assert.equal(
    await page.locator('.pane.focused .tab.selected').getAttribute('title'),
    '旅行手记/奈良一日游.md',
  )
  assert.equal(await raw(travel), original)
})

test('reduced motion skips split animations and cancelled drags leave the layout alone', async (t) => {
  const { page, by } = await setup(t)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const tab = page.getByRole('tab')
  const [x, y] = await point(tab)
  const area = await page.locator('.work').boundingBox()
  const preview = page.locator('.split-preview')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 14, y, { steps: 3 })
  for (const [side, offset] of [
    ['left', 0.08],
    ['center', 0.5],
    ['right', 0.9],
  ]) {
    await page.mouse.move(area.x + area.width * offset, area.y + area.height / 2, { steps: 3 })
    await page.locator('.split-preview[data-drop="' + side + '"]').waitFor()
    assert.equal(await preview.evaluate((el) => getComputedStyle(el).transitionDuration), '0s')
    assert.equal(await preview.evaluate((el) => el.getAnimations({ subtree: true }).length), 0)
  }
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.split-preview')).opacity === '0')
  assert.equal(await page.locator('.pane').count(), 1)
  await tab.click({ button: 'right' })
  await by('向右分屏').click()
  await by('关闭空白分屏').waitFor()
  assert.equal(
    await page.locator('.pane.focused').evaluate((el) => getComputedStyle(el).animationName),
    'none',
  )
  assert.equal(
    await page.locator('.divider').evaluate((el) => getComputedStyle(el, '::after').transitionDuration),
    '0s',
  )
})

test('divider bursts reuse dimensions, preserve the grab offset and commit the release before the next frame', async (t) => {
  const { page, by } = await setup(t)
  await page.getByRole('tab').click({ button: 'right' })
  await by('向右分屏').click()
  const handle = page.locator('.divider.x')
  const box = await handle.boundingBox()
  const origin = box.x + 1,
    y = box.y + 80
  await handle.evaluate((el) => {
    el.addEventListener(
      'pointerdown',
      (e) => {
        window.resizePointer = e.pointerId
      },
      { once: true },
    )
    window.firstEditor = document.querySelector('.ProseMirror')
  })
  await page.mouse.move(origin, y)
  await page.mouse.down()
  await page.mouse.move(origin + 55, y, { steps: 4 })
  await page.waitForFunction(
    (x) => Math.abs(document.querySelector('.divider.x').getBoundingClientRect().x - x) < 1,
    box.x + 55,
  )
  const count = await handle.evaluate(
    (el, { origin, y }) => {
      const desk = el.parentElement
      let reads = 0
      const rect = desk.getBoundingClientRect.bind(desk)
      desk.getBoundingClientRect = () => {
        reads++
        return rect()
      }
      const emit = (type, offset) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerId: window.resizePointer,
            clientX: origin + offset,
            clientY: y,
            buttons: type === 'pointerup' ? 0 : 1,
          }),
        )
      for (let i = 0; i < 64; i++) emit('pointermove', i * 2)
      const previous = reads
      delete desk.getBoundingClientRect
      emit('pointerup', -37)
      return previous
    },
    { origin, y },
  )
  assert.equal(count, 0)
  await page.mouse.up()
  await page.waitForFunction(
    (x) => Math.abs(document.querySelector('.divider.x').getBoundingClientRect().x - x) < 1,
    box.x - 37,
  )
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  assert.ok(Math.abs((await handle.boundingBox()).x - box.x + 37) < 1)
  assert.ok(await page.evaluate(() => window.firstEditor === document.querySelector('.ProseMirror')))
  await page.reload()
  await handle.waitFor()
  assert.ok(Math.abs((await handle.boundingBox()).x - box.x + 37) < 1)
  await handle.dblclick()
  await page.waitForFunction(() => document.querySelector('.divider.x').ariaValueNow === '50')
  await handle.press('ArrowLeft')
  await page.waitForFunction(() => document.querySelector('.divider.x').ariaValueNow === '45')
})

async function syncUI(t, blank = false) {
  const { page, menu } = await desktop(t, false, blank)
  const by = (name) => page.getByRole('button', { name, exact: true })
  const calls = () =>
    page.evaluate(() => window.calls.filter((c) => c.action === 'sync').map((c) => c.sync.op))
  const indicator = page.locator('.sync-button > button')
  const connect = async () => {
    await menu()
    await by('同步设置').click()
    await page.getByLabel('GitHub 仓库地址').fill('https://github.com/example/notes.git')
    assert.equal(await page.getByLabel('停止编辑后').inputValue(), '5')
    assert.equal(await page.getByLabel('定时检查').inputValue(), '30')
    await by('预览同步').click()
    await page.locator('.sync-file').waitFor()
    assert.equal((await calls()).includes('push'), false)
    await by('确认连接并同步').click()
    await page.locator('dialog').waitFor({ state: 'detached' })
    await indicator.waitFor()
  }
  return { page, by, calls, indicator, connect }
}
test('GitHub sync is opt-in, confirms before publishing, pauses and disconnects without removing files', async (t) => {
  const { page, by, calls, indicator, connect } = await syncUI(t)
  assert.equal(await indicator.count(), 0)
  assert.deepEqual(await calls(), ['status'])
  await connect()
  assert.deepEqual((await calls()).slice(-3), ['preview', 'apply', 'push'])
  await indicator.click()
  await by('暂停自动同步').click()
  await page.waitForFunction(() => window.syncState.config.paused)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.clock.fastForward(31 * 60_000)
  assert.equal((await calls()).at(-1), 'settings')
  await indicator.click()
  await by('立即同步').click()
  await page.waitForFunction(() => window.calls.filter((c) => c.sync?.op === 'push').length === 2)
  await indicator.click()
  await by('同步记录').click()
  assert.match(await page.locator('.sync-log').innerText(), /同步完成/)
  await page.locator('dialog header button').click()
  await indicator.click()
  await by('同步设置').click()
  await by('断开同步').click()
  await by('断开同步').click()
  await indicator.waitFor({ state: 'detached' })
  assert.equal((await calls()).at(-1), 'disconnect')
  assert.equal(await page.locator('.ProseMirror h1').textContent(), '研究计划')
})
test('GitHub first upload failure keeps the connection, shows the reason and lets the user retry', async (t) => {
  const { page, by, indicator, calls } = await syncUI(t)
  const reason = '上传失败（HTTP 502）。传输中断，请稍后重试。'
  await page.evaluate((message) => (window.uploadFailure = message), reason)
  await page.locator('.vault-btn').click()
  await by('同步设置').click()
  await page.getByLabel('GitHub 仓库地址').fill('https://github.com/example/notes.git')
  await by('预览同步').click()
  await by('确认连接并同步').click()
  await page.getByText('同步未完成 · 本地修改已保存', { exact: true }).waitFor()
  assert.equal(await page.locator('dialog [role=alert]').innerText(), reason)
  assert.equal(await page.getByLabel('GitHub 仓库地址').inputValue(), 'https://github.com/example/notes.git')
  await page.locator('dialog header button').click()
  await indicator.click()
  await by('同步记录').click()
  assert.ok((await page.locator('.sync-log').innerText()).includes(reason))
  await by('关闭').last().click()
  await page.evaluate(() => (window.uploadFailure = ''))
  await indicator.click()
  await by('立即同步').click()
  await page.getByRole('button', { name: /GitHub 同步 · 已同步/ }).waitFor()
  assert.equal((await calls()).filter((c) => c === 'preview').length, 1)
  assert.equal((await calls()).filter((c) => c === 'push').length, 2)
})
test('GitHub transport switch keeps the same notes and leaves retry to the user', async (t) => {
  const { page, by, calls } = await syncUI(t)
  await page.evaluate(() => {
    window.uploadFailure = '上传失败（HTTP 401）。这次上传请求未通过身份验证。'
    window.failProtocol = true
  })
  const address = page.getByLabel('GitHub 仓库地址')
  await page.locator('.vault-btn').click()
  await by('同步设置').click()
  assert.equal(await by('切换到 SSH').count(), 0)
  await address.fill('https://github.com/example/notes.git')
  await by('预览同步').click()
  await by('确认连接并同步').click()
  await page.getByText(/HTTP 401/).waitFor()
  await page.getByLabel('停止编辑后').selectOption('10')
  await by('切换到 SSH').click()
  await page.getByText(/没有接受本机的 SSH 密钥/).waitFor()
  assert.equal(await address.inputValue(), 'https://github.com/example/notes.git')
  await page.evaluate(() => (window.failProtocol = false))
  await by('切换到 SSH').click()
  await by('切换到 HTTPS').waitFor()
  assert.equal(await address.inputValue(), 'git@github.com:example/notes.git')
  assert.equal(await page.getByLabel('同步分支').inputValue(), 'main')
  assert.equal(await page.getByLabel('停止编辑后').inputValue(), '10')
  assert.equal(await page.locator('dialog [role=alert]').count(), 0)
  assert.deepEqual((await calls()).slice(-3), ['push', 'protocol', 'protocol'])
  await page.evaluate(() => (window.uploadFailure = ''))
  await by('立即同步').click()
  await page.getByRole('button', { name: /GitHub 同步 · 已同步/ }).waitFor()
  assert.deepEqual((await calls()).slice(-3), ['plan', 'apply', 'push'])
})
test('GitHub conflict choices stay local until reviewed and offline retries wait for connectivity', async (t) => {
  const { page, by, calls, indicator, connect } = await syncUI(t)
  await connect()
  await page.evaluate(() => {
    window.syncFiles = [{ kind: 'conflict', path: '笔记.md', local: '我的版本', remote: '远端版本' }]
    window.dispatchEvent(new Event('online'))
  })
  await page.getByRole('button', { name: /有待确认的文件/ }).waitFor()
  assert.equal((await calls()).at(-1), 'plan')
  await indicator.click()
  await by('查看待确认的文件').click()
  assert.equal(await page.getByLabel('解决冲突 笔记.md').inputValue(), 'both')
  await by('确认并同步').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.equal(
    await page.evaluate(() => window.calls.findLast((c) => c.sync?.op === 'apply').sync.choices['笔记.md']),
    'both',
  )
  await page.evaluate(() => {
    window.offline = true
    window.dispatchEvent(new Event('online'))
  })
  await page.getByRole('button', { name: /同步未完成/ }).waitFor()
  assert.equal((await calls()).at(-1), 'plan')
  await page.evaluate(() => {
    window.offline = false
    window.syncFiles = []
    window.dispatchEvent(new Event('online'))
  })
  await page.getByRole('button', { name: /GitHub 同步 · 已同步/ }).waitFor()
  assert.equal((await calls()).at(-1), 'push')
})
test('GitHub sync cannot replace a new unsaved edit made while waiting for the network', async (t) => {
  const { page, by, calls, indicator, connect } = await syncUI(t)
  await connect()
  await page.evaluate(() => {
    window.holdPlan = true
    window.syncFiles = [{ path: '笔记.md', kind: 'download' }]
  })
  await indicator.click()
  await by('立即同步').click()
  await page.waitForFunction(() => !!window.resumePlan)
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' 保留我')
  await page.evaluate(() => window.resumePlan())
  await page.getByRole('button', { name: /同步未完成/ }).waitFor()
  assert.equal((await calls()).filter((x) => x === 'apply').length, 1)
  assert.match(await page.locator('.ProseMirror h1').innerText(), /保留我/)
})

const styledCombinations = ['B', 'I', 'U', 'BI', 'BU', 'IU', 'BIU']
async function checkStyledText(area) {
  const actual = await area.locator('p').evaluateAll((list) =>
    list.map((p) => ({
      text: p.textContent,
      color: p.querySelector('[data-ink]')?.textContent,
      styles: ['strong', 'em', 'u'].map((tag) => p.querySelector(tag)?.textContent || ''),
    })),
  )
  assert.deepEqual(
    actual,
    styledCombinations.map((code) => ({
      text: '前重点文字后',
      color: '重点文字',
      styles: [...'BIU'].map((k) => (code.includes(k) ? '重点文字' : '')),
    })),
  )
}
test('all combinations of bold, italic and underline followed by text color survive reload inside Chinese words', async (t) => {
  const { page, editor, by, save, raw } = await setup(t)
  await raw(travel, styledCombinations.map(() => '前重点文字后').join('\n\n'))
  await page.reload()
  for (const [i, code] of styledCombinations.entries()) {
    const p = editor.locator('p').nth(i)
    await p.click()
    await p.evaluate((el) => getSelection().setBaseAndExtent(el.firstChild, 1, el.firstChild, 5))
    for (const k of code)
      await by({ B: '加粗', I: '斜体', U: '下划线' }[k] + ' (' + labelKey + k + ')').click()
    await by('文字颜色').click()
    await by('红色').click()
  }
  await save()
  const stored = await raw(travel)
  assert.ok(stored.includes('前<span style="color: #cd493d">***<u>重点文字</u>***</span>后'))
  await page.reload()
  await editor.locator('u').first().waitFor()
  await checkStyledText(editor)
  await by('阅读预览').click()
  await checkStyledText(page.locator('.preview'))
  await by('Markdown 源码').click()
  await by('富文本编辑').click()
  await checkStyledText(editor)
  assert.equal(await raw(travel), stored)
})
test('old color tags inside stars open without literal delimiters or rewriting the source', async (t) => {
  const { page, editor, raw, by } = await setup(t)
  const source = styledCombinations
    .map((code) => {
      const delimiter = (code.includes('B') ? '**' : '') + (code.includes('I') ? '*' : '')
      const span = '<span style="color: #218575">重点文字</span>'
      return '前' + delimiter + (code.includes('U') ? '<u>' + span + '</u>' : span) + delimiter + '后'
    })
    .join('\n\n')
  await raw(travel, source)
  await page.reload()
  await editor.locator('u').first().waitFor()
  await checkStyledText(editor)
  await by('阅读预览').click()
  await checkStyledText(page.locator('.preview'))
  assert.equal(await raw(travel), source)
})

test('GitHub downloads stay synced after delayed disk notifications and concurrent writes are checked', async (t) => {
  const { page, calls, indicator, connect } = await syncUI(t)
  await page.evaluate(() => {
    window.diskUnchanged = true
    window.syncFiles = [{ path: '笔记.md', kind: 'download' }]
  })
  await connect()
  await page.clock.fastForward(500)
  await page.evaluate(() => window.dispatchEvent(new Event('znote:changed')))
  assert.match(await indicator.getAttribute('aria-label'), /已同步/)
  const waitIdle = async () => {
    for (let i = 0; i < 5; i++) await page.clock.fastForward(60_000)
    await page.clock.fastForward(3500)
  }
  await waitIdle()
  assert.equal((await calls()).at(-1), 'checkpoint')
  assert.equal((await calls()).filter((x) => x === 'push').length, 1)
  await page.evaluate(() => {
    window.diskUnchanged = false
    window.dispatchEvent(new Event('znote:wake'))
  })
  await page.waitForFunction(() => window.calls.filter((c) => c.sync?.op === 'push').length === 2)
  await page.evaluate(() => window.dispatchEvent(new Event('znote:changed')))
  await waitIdle()
  await page.waitForFunction(() => window.calls.filter((c) => c.sync?.op === 'push').length === 3)
  await page.evaluate(() => window.dispatchEvent(new Event('znote:edited')))
  await page.getByRole('button', { name: /有本地修改待同步/ }).waitFor()
})

test('GitHub timer restarts after an idle upload and also checks wake and exit', async (t) => {
  const { page, calls, connect } = await syncUI(t)
  await connect()
  const advance = async (minutes) => {
    for (let i = 0; i < minutes; i++) await page.clock.fastForward(60_000)
  }
  const count = async (op) => (await calls()).filter((c) => c === op).length
  await advance(15)
  await page.evaluate(() => window.dispatchEvent(new Event('znote:edited')))
  await advance(4)
  assert.equal(await count('push'), 1)
  await advance(1)
  await page.clock.fastForward(3200)
  await page.waitForFunction(() => window.calls.filter((c) => c.sync?.op === 'push').length === 2)
  await advance(11)
  assert.equal(await count('push'), 2)
  await advance(19)
  await page.clock.fastForward(3200)
  await page.waitForFunction(() => window.calls.filter((c) => c.sync?.op === 'push').length === 3)
  await page.evaluate(() => window.dispatchEvent(new Event('znote:wake')))
  await page.waitForFunction(() => window.calls.filter((c) => c.sync?.op === 'push').length === 4)
  assert.equal(await page.evaluate(() => window.znoteClose()), true)
  assert.equal(await count('leave'), 1)
})

const weightedGraph = `graph LR
  s((s)) -->|6| a((a))
  s -->|2| b((b))
  a -->|1| c((c))
  a -->|3| b
  b -->|3| a
  b -->|7| c
  b -->|4| d((d))
  c -->|2| d
  d -->|1| a
  d -->|1| c`

async function diagramSVG(img) {
  await img.waitFor()
  return img.evaluate((el) => decodeURIComponent(el.src.split(',').slice(1).join(',')))
}

test('Mermaid renders a weighted graph offline, edits its source and saves only Markdown', async (t) => {
  const { page, editor, by, raw, save } = await setup(t)
  assert.equal(await page.locator('.diagram-renderer').count(), 0)
  const md = '```mermaid\n' + weightedGraph + '\n```\n\n说明'
  await raw(travel, md)
  await page.reload()
  const img = editor.locator('.diagram img')
  const svg = await diagramSVG(img)
  assert.equal((svg.match(/class="node /g) ?? []).length, 5)
  const weights = await img.evaluate((el) => {
    const svg = decodeURIComponent(el.src.split(',')[1])
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
    return Array.from(doc.querySelectorAll('.edgeLabel'), (label) => label.textContent.trim())
  })
  assert.deepEqual(weights.sort(), ['1', '1', '1', '2', '2', '3', '3', '4', '6', '7'])
  assert.equal(await editor.locator('.diagram pre').isVisible(), false)
  assert.equal(await page.locator('.diagram-renderer').getAttribute('sandbox'), 'allow-scripts')
  await by('编辑 Mermaid 源码').click()
  const code = editor.locator('pre code')
  await code.waitFor()
  assert.equal(await code.textContent(), weightedGraph)
  await code.evaluate((el) => getSelection().collapse(el.firstChild, el.firstChild.length))
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('  d --> 终点')
  await by('查看图表').click()
  assert.match(await diagramSVG(img), /终点/)
  await save()
  const saved = md.replace(weightedGraph, weightedGraph + '\n  d --> 终点')
  assert.equal(await raw(travel), saved)
  await by('阅读预览').click()
  assert.match(await diagramSVG(page.locator('.preview .diagram img')), /终点/)
  await by('Markdown 源码').click()
  await page.locator('.cm-line', { hasText: 'd --> 终点' }).waitFor()
  await by('富文本编辑').click()
  assert.match(await diagramSVG(img), /终点/)
  await page.reload()
  assert.match(await diagramSVG(img), /终点/)
  await editor.locator('p').click()
  await page.keyboard.insertText('补充')
  assert.equal(await editor.locator('.diagram pre').isVisible(), false)
  assert.ok((await editor.locator('p').textContent()).includes('补充'))
})

test('Mermaid isolates faulty diagrams, leaves ordinary code alone and follows the theme', async (t) => {
  const { page, by, editor, raw, save } = await setup(t)
  const md = [
    '```mermaid\nflowchart LR\nA --> [\n```',
    '~~~Mermaid\ngraph TD\nA[[步骤]] --> B[结果]\n~~~',
    '```js\ngraph TD\n```',
    '公式 $x^2$',
  ].join('\n\n')
  await raw(travel, md)
  await page.reload()
  const failed = editor.locator('.diagram[data-state=error]')
  await failed.locator('pre').waitFor()
  assert.match(await failed.innerText(), /Mermaid/)
  assert.match(await failed.innerText(), /A --> \[/)
  const img = editor.locator('.diagram[data-state=ready] img')
  const light = await diagramSVG(img)
  assert.match(light, /步骤/)
  await page.locator('.top .theme-toggle').click()
  await page.waitForFunction((old) => {
    const img = document.querySelector('.diagram[data-state=ready] img')
    return img && !img.src.endsWith(encodeURIComponent(old))
  }, light)
  assert.notEqual(await diagramSVG(img), light)
  await save()
  assert.equal(await raw(travel), md)
  await by('阅读预览').click()
  await page.locator('.preview .diagram[data-state=error] pre').waitFor()
  assert.match(await diagramSVG(page.locator('.preview .diagram[data-state=ready] img')), /结果/)
  assert.equal(await page.locator('.preview pre:visible').count(), 2)
  assert.equal(await page.locator('.preview .katex').count(), 1)
})

test('inserting Mermaid allows normal code editing and Escape shows the new diagram', async (t) => {
  const { page, by, editor } = await setup(t)
  await newBody(page)
  await by('插入').click()
  await by('Mermaid 图表').click()
  await editor.locator('.editing-diagram pre').waitFor()
  await page.keyboard.insertText('sequenceDiagram')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('甲->>乙: 你好')
  await page.keyboard.press('Escape')
  assert.match(await diagramSVG(editor.locator('.diagram img')), /你好/)
})

test('pasting a single Mermaid fence into an empty paragraph keeps the caret below the diagram', async (t) => {
  const { page, editor, by, save, raw } = await setup(t)
  await newBody(page)
  const paste = (text) =>
    editor.evaluate((el, text) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', text)
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    }, text)
  const block = '```mermaid\n' + weightedGraph + '\n```'
  await paste(block.replaceAll('\n', '\r\n'))
  await editor.locator('.diagram img').waitFor()
  await page.keyboard.insertText('补充说明')
  assert.equal(await editor.locator('.diagram + p').textContent(), '补充说明')
  await save()
  assert.equal(await raw('旅行手记/未命名.md'), block + '\n\n补充说明')
  await by('编辑 Mermaid 源码').click()
  await editor.locator('.editing-diagram').waitFor()
  await by('阅读预览').click()
  await page.locator('.preview .diagram img').waitFor()
  await by('富文本编辑').click()
  await editor.locator('.diagram img').waitFor()
  await editor.locator('p').click()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await paste(block + '\n\n普通文本\n\n' + block)
  assert.match(await editor.innerText(), /普通文本/)
  assert.equal(await editor.locator('.diagram').count(), 1)
})

test('finding text in a Mermaid diagram reveals its source only while needed', async (t) => {
  const { page, raw, by } = await setup(t)
  await raw(travel, '```mermaid\ngraph LR\n起点 --> 终点\n```')
  await page.reload()
  for (const mode of ['.ProseMirror', '.preview']) {
    if (mode === '.preview') await by('阅读预览').click()
    const diagram = page.locator(mode + ' .diagram')
    await diagram.locator('img').waitFor()
    await page.keyboard.press(mod + 'f')
    await page.getByLabel('查找', { exact: true }).fill('终点')
    await diagram.locator('pre').waitFor()
    await page.keyboard.press('Escape')
    await diagram.locator('pre').waitFor({ state: 'hidden' })
  }
})

test('typing a Mermaid fence opens its source and leaving it renders a static diagram', async (t) => {
  const { page, editor, save, raw } = await setup(t)
  await newBody(page)
  await page.keyboard.type('```mermaid')
  await page.keyboard.press('Enter')
  await editor.locator('.editing-diagram pre').waitFor()
  await page.keyboard.insertText('graph LR')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('A --> B')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.insertText('继续写正文')
  await editor.locator('.diagram img').waitFor()
  assert.equal(await editor.locator('.diagram + p').textContent(), '继续写正文')
  await save()
  assert.equal(await raw('旅行手记/未命名.md'), '```mermaid\ngraph LR\nA --> B\n```\n\n继续写正文')
})

test('TeX formulas in tables and blocks render offline and survive rich editing and preview', async (t) => {
  const { page, by, raw, save, editor } = await setup(t)
  const formulas = ['$O/\\Omega/\\Theta$', '$2^{n+1}$', '$(n+a)^b$', '$+17$', '$\\to$', '$a_1*b_2*c_3$']
  const block = '$$\n\\frac{1}{2} + \\sqrt{x}\n$$'
  const md = [
    '# 复习',
    '| 内容 | 日期 |\n| --- | --- |\n| 中文' + formulas.join(' 与 ') + '结束 | 今天 |',
    block,
    '\\(x_0\\) 和 $5 元，另付 $10。',
    '\\[a < b\\]',
    '`$x$` 和 \\$不渲染$',
    '~~~\n$y$\n~~~',
    '尾段',
  ].join('\n\n')
  await raw(travel, md)
  await page.reload()
  await editor.locator('h1').waitFor()
  async function check() {
    const cells = page.locator('.paper td .formula')
    assert.deepEqual(await cells.evaluateAll((list) => list.map((el) => el.title)), formulas)
    assert.equal(await page.locator('.paper .formula .katex').count(), formulas.length + 3)
    assert.equal(await page.locator('.paper .display-formula .mfrac').count(), 1)
    assert.equal(await page.locator('.paper code .formula').count(), 0)
  }
  await check()
  await editor.locator('p').last().click()
  await page.keyboard.insertText('补充')
  await save()
  const written = await raw(travel)
  for (const raw of [...formulas, block, '\\[a < b\\]', '\\$不渲染$'])
    assert.ok(written.includes(raw), written)
  await by('阅读预览').click()
  await page.locator('.preview .paper').waitFor()
  await check()
  await by('Markdown 源码').click()
  await page.locator('.cm-line', { hasText: '$2^{n+1}$' }).waitFor()
  await by('富文本编辑').click()
  await editor.locator('h1').waitFor()
  await check()
})
test('typed TeX formulas leave code alone and invalid expressions stay readable', async (t) => {
  const { page, editor, raw, save } = await setup(t)
  await raw(travel, '# 公式\n\n无效 $\\invalidCommand{1}$\n\n输入')
  await page.reload()
  await editor.locator('h1').waitFor()
  assert.ok((await editor.innerText()).includes('$\\invalidCommand{1}$'))
  await editor.locator('p').last().click()
  await page.keyboard.press('End')
  await page.keyboard.type('$x^2$')
  await editor.locator('.formula .katex').waitFor()
  await page.keyboard.press('Enter')
  await page.keyboard.type('$$x_2$$')
  await editor.locator('.display-formula .katex').waitFor()
  await save()
  assert.ok((await raw(travel)).includes('$x^2$'))
  assert.ok((await raw(travel)).includes('$$x_2$$'))
})

test('opening a workspace window keeps the original sync session active', async (t) => {
  const { page, calls, connect, indicator } = await syncUI(t)
  await connect()
  const previous = await calls()
  await page.locator('.vault-btn').click()
  await page.getByTitle('/实验/research').press('Enter')
  await page.waitForFunction(() => window.calls.some((c) => c.action === 'newWindow'))
  assert.deepEqual(await calls(), previous)
  await indicator.click()
  await page.getByRole('button', { name: '立即同步', exact: true }).click()
  await page.waitForFunction(() => window.calls.filter((c) => c.sync?.op === 'push').length === 2)
  assert.deepEqual((await calls()).slice(-3), ['plan', 'apply', 'push'])
})

test('selecting a workspace row opens its own window and preserves the original editor and undo history', async (t) => {
  const { page, menu } = await desktop(t)
  const heading = page.locator('.ProseMirror h1')
  await heading.click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('草稿')
  await menu()
  assert.deepEqual(await page.locator('.folder-picker > small').allTextContents(), [
    '笔记空间',
    '打开空间',
    '当前空间 · research',
  ])
  await page.getByTitle('/实验/research').click()
  assert.equal(await heading.innerText(), '研究计划草稿')
  assert.equal(await page.locator('.folder-picker').count(), 0)
  await heading.click()
  await page.keyboard.press(mod + 'z')
  assert.equal(await heading.innerText(), '研究计划')
  await menu()
  assert.equal(await page.getByText('在新窗口打开文件夹…').count(), 0)
  await page.getByRole('button', { name: '新建窗口', exact: true }).click()
  await page.keyboard.press(apple ? 'Meta+Shift+n' : 'Control+Shift+n')
  assert.deepEqual(
    await page.evaluate(() => window.calls.filter((c) => c.action === 'newWindow').map((c) => c.path)),
    ['/实验/research', '', ''],
  )
  assert.equal(
    await page.evaluate(() => window.calls.some((c) => c.action === 'workspace' || c.action === 'pick')),
    false,
  )
  assert.equal(await page.locator('.ProseMirror h1').innerText(), '研究计划')
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('znote:spaces', {
        detail: { workspaces: ['/论文/research', '/新空间'], names: { '/新空间': '讲义' } },
      }),
    ),
  )
  await menu()
  assert.match(await page.getByTitle('/新空间').innerText(), /讲义/)
})

test('sidebar file clipboard saves first, supports the root and folders, and never deletes the original', async (t) => {
  const { page, file, right, choose, calls } = await fileMenu(t)
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.insertText('最后一笔')
  await right('笔记.md')
  await choose('复制文件')
  await page.locator('.toast', { hasText: '已复制' }).waitFor()
  assert.equal((await calls('copyFile'))[0].version, '2')
  assert.ok((await calls('write'))[0].text.includes('最后一笔'))
  await right('资料')
  await choose('粘贴文件')
  await file('资料/笔记.md').waitFor()
  await right('资料/文献.md')
  await choose('复制文件')
  await page.locator('.section-title[data-drop-dir]').click({ button: 'right' })
  await choose('粘贴文件')
  await file('文献.md').waitFor()
  await file('插图.png').focus()
  await page.keyboard.press('Control+c')
  await file('资料库').focus()
  await page.keyboard.press('Control+v')
  await file('资料库/插图.png').waitFor()
  assert.equal((await calls('move')).length, 0)
  assert.equal((await calls('trash')).length, 0)
  assert.equal(await file('笔记.md').count(), 1)
  await page.evaluate(() => (window.failSave = true))
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.insertText('冲突')
  await right('笔记.md')
  await choose('复制文件')
  await page.locator('.toast', { hasText: '保存问题' }).waitFor()
  assert.equal((await calls('copyFile')).length, 3)
})

test('sidebar paste and duplicate bundle images without rewriting the source note', async (t) => {
  const { page, file, right, choose, calls } = await fileMenu(t)
  const input = '![](../插图.png "示意图")\n\n<img src="../插图.png" width="240">'
  await page.evaluate((text) => {
    window.testNotes = { '资料/文献.md': text }
    window.entries[''].push({ path: 'assets', dir: true })
    window.entries.assets = [{ path: 'assets/插图.png', dir: false }]
    window.transfers = 0
    addEventListener('znote:edited', () => window.transfers++)
  }, input)
  await file('资料').click()
  await right('资料/文献.md')
  await choose('复制文件')
  await page.locator('.section-title[data-drop-dir]').click({ button: 'right' })
  await choose('粘贴文件')
  await file('文献.md').waitFor()
  const [source] = await calls('copyFile')
  assert.deepEqual(source.note.images, ['插图.png'])
  const [prepare, commit] = await calls('pasteFile')
  assert.equal(prepare.plan, undefined)
  assert.deepEqual(commit.plan, {
    id: source.note.id,
    directory: 'assets',
    names: ['插图-1.png'],
    text: input.replaceAll('../插图.png', 'assets/插图-1.png'),
  })
  assert.equal(await page.evaluate(() => window.transfers), 1)
  await right('资料/文献.md')
  await choose('创建副本')
  await file('资料/文献 副本.md').waitFor()
  const [duplicate] = await calls('duplicate')
  assert.equal(duplicate.plan.text, input.replaceAll('../插图.png', 'assets/插图.png'))
  assert.equal(duplicate.plan.directory, '资料/assets')
  assert.equal((await calls('write')).length, 0)
})

test('cross-window drag copies only on drop and always targets the hovered folder', async (t) => {
  const { page, file, calls } = await fileMenu(t)
  const start = await file('笔记.md').boundingBox()
  await page.mouse.move(start.x + 14, start.y + 8)
  await page.mouse.down()
  await page.mouse.move(start.x + 35, start.y + 8)
  await page.mouse.move(-50, 188)
  await page.mouse.up()
  await page.waitForFunction(() => window.calls.some((r) => r.action === 'fileDrag' && r.name === 'drop'))
  assert.equal((await calls('move')).length, 0)
  assert.equal(await file('笔记.md').count(), 1)
  const drag = async (ticket) =>
    file('资料库').evaluate((el, ticket) => {
      const r = el.getBoundingClientRect()
      window.dispatchEvent(
        new CustomEvent('znote:fileDrag', {
          detail: { x: (r.x + 10) / innerWidth, y: (r.y + 12) / innerHeight, ticket },
        }),
      )
    }, ticket)
  await drag()
  await page.locator('[data-copy-active]').waitFor()
  assert.equal((await calls('pasteFile')).length, 0)
  await drag('one-use')
  await file('资料库/来自另一窗口.md').waitFor()
  assert.equal((await calls('pasteFile'))[0].name, 'one-use')
  assert.equal(await page.locator('[data-copy-active]').count(), 0)
})

test('cross-window note drop offers cancel, note-only and images, without blocking typing or scrolling during copy', async (t) => {
  const { page, file, button, calls } = await fileMenu(t)
  await page.evaluate(() => {
    window.noteCopy = {
      id: 'drop',
      name: '外部.md',
      images: ['a.png'],
      parts: ['![](', ') ![](', ')'],
      order: [0, 0],
    }
  })
  const drop = async (ticket) => {
    await file('资料库').evaluate((el, ticket) => {
      const r = el.getBoundingClientRect()
      window.dispatchEvent(
        new CustomEvent('znote:fileDrag', {
          detail: { x: (r.x + 10) / innerWidth, y: (r.y + 9) / innerHeight, ticket },
        }),
      )
    }, ticket)
    await page.getByRole('dialog', { name: '同时复制图片？' }).waitFor()
    assert.match(await page.locator('dialog').innerText(), /1 张本地图片/)
  }
  await drop('cancel')
  await page.keyboard.press('Escape')
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.equal((await calls('pasteFile')).at(-1).choice, 'cancel')
  assert.equal(await file('资料库/来自另一窗口.md').count(), 0)
  await drop('just-note')
  await button('仅复制笔记').click()
  await file('资料库/来自另一窗口.md').waitFor()
  assert.equal((await calls('pasteFile')).at(-1).choice, 'noteOnly')
  await page.evaluate(() => {
    window.holdCopy = true
    window.entries.资料库 = []
  })
  await drop('with-images')
  await button('同时复制图片').click()
  await page.waitForFunction(() => !!window.finishCopy)
  assert.equal((await calls('pasteFile')).at(-1).plan.text, '![](assets/a.png) ![](assets/a.png)')
  assert.equal(await page.locator('.busy').count(), 0)
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('复制中输入')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('滚动段落\n'.repeat(100))
  const area = page.locator('.area.rich')
  await area.evaluate((el) => (el.scrollTop = 0))
  await area.hover()
  await page.mouse.wheel(0, 280)
  await page.waitForFunction(() => document.querySelector('.area.rich').scrollTop > 0)
  assert.match(await page.locator('.ProseMirror').innerText(), /复制中输入/)
  await page.evaluate(() => window.finishCopy())
  await page.locator('.toast', { hasText: '包含 1 张图片' }).waitFor()
})

test('drag inside the workspace lets images stay put with rebased links, or cancels with no disk writes', async (t) => {
  const { page, file, button, calls } = await fileMenu(t)
  await page.evaluate(() => (window.testNotes = { '资料/文献.md': '# 复习\n\n![](../插图.png)\n' }))
  await file('资料').click()
  const root = page.locator('.section-title[data-drop-dir]')
  await file('资料/文献.md').dragTo(root)
  await button('取消').click()
  assert.equal((await calls('move')).length, 0)
  await file('资料/文献.md').dragTo(root)
  await button('仅移动笔记').click()
  await file('文献.md').waitFor()
  assert.equal((await calls('move')).length, 1)
  assert.equal((await calls('write'))[0].text, '# 复习\n\n![](插图.png)\n')
  await file('插图.png').waitFor()
})

test('moving shared images waits for link approval and handles destination collisions', async (t) => {
  const { page, file, button, calls } = await fileMenu(t)
  await page.evaluate(() => {
    window.testNotes = {
      '资料/文献.md': '![](../插图.png)',
      '笔记 副本.md': '<img src="插图.png" width="140">',
    }
    window.entries.资料库 = [{ path: '资料库/assets', dir: true }]
    window.entries['资料库/assets'] = [{ path: '资料库/assets/插图.png', dir: false }]
  })
  await file('资料').click()
  await file('资料/文献.md').dragTo(file('资料库'))
  await button('同时移动图片').click()
  await page.getByRole('dialog', { name: '同时更新其他笔记中的链接？' }).waitFor()
  assert.match(await page.locator('dialog').innerText(), /笔记 副本.md/)
  assert.equal((await calls('move')).length, 0)
  await button('继续并更新链接').click()
  await file('资料库/文献.md').waitFor()
  assert.deepEqual(
    (await calls('move')).map((r) => r.destination),
    ['资料库/assets/插图-1.png', '资料库/文献.md'],
  )
  assert.deepEqual(Object.fromEntries((await calls('write')).map((r) => [r.path, r.text])), {
    '资料库/文献.md': '![](assets/插图-1.png)',
    '笔记 副本.md': '<img src="资料库/assets/插图-1.png" width="140">',
  })
})

test('GitHub cloning asks for the address before picking a location and never switches on cancel or failure', async (t) => {
  const { page, menu } = await desktop(t)
  const by = (name) => page.getByRole('button', { name, exact: true })
  const input = page.locator('#clone-url')
  const parent = page.locator('#clone-parent')
  const name = page.locator('.vault-btn .name')
  const open = async () => {
    await menu()
    await page.locator('.clone-space').click()
    await input.waitFor()
    assert.ok(await input.evaluate((el) => el === document.activeElement))
    assert.ok((await input.boundingBox()).y < (await parent.boundingBox()).y)
  }
  await open()
  assert.equal(
    await page.evaluate(() => window.calls.some((c) => ['pick', 'clonePick'].includes(c.action))),
    false,
  )
  await input.fill('https://github.com/example/notes.git/')
  await parent.click()
  assert.ok(await by('预览克隆').isDisabled())
  await page.evaluate(() => (window.cloneParent = 'C:\\文档\\'))
  await parent.click()
  assert.equal(await page.locator('.clone-path').innerText(), '将创建 C:\\文档\\notes')
  await page.evaluate(() => (window.cloneParent = null))
  await parent.click()
  assert.equal(await page.locator('.clone-path').innerText(), '将创建 C:\\文档\\notes')
  await page.evaluate(() => (window.cloneParent = '/文稿'))
  await parent.click()
  await by('预览克隆').click()
  await page.locator('.sync-file').waitFor()
  assert.equal(await name.textContent(), 'research')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() =>
    window.calls.some((c) => c.action === 'clone' && c.sync.op === 'cancel' && c.path === '/文稿'),
  )
  assert.equal(await name.textContent(), 'research')
  await open()
  await input.fill('https://user@github.com/example/notes')
  await parent.click()
  await by('预览克隆').click()
  await page.getByRole('alert').waitFor()
  assert.equal(
    await page.evaluate(() => window.calls.some((c) => c.sync?.config?.url?.includes('user@'))),
    false,
  )
  await input.fill('git@github.com:example/notes.git')
  await page.locator('summary').click()
  await page.getByLabel('同步分支').fill('writing')
  await page.getByLabel('自动同步', { exact: true }).selectOption('off')
  await by('预览克隆').click()
  await by('返回').click()
  assert.equal(await input.inputValue(), 'git@github.com:example/notes.git')
  await by('预览克隆').click()
  await page.evaluate(() => (window.cloneFailure = '无法新建文件夹'))
  await by('克隆并打开').click()
  assert.equal(await page.getByRole('alert').innerText(), '无法新建文件夹')
  assert.equal(await name.textContent(), 'research')
  assert.equal(await page.locator('.ProseMirror h1').textContent(), '研究计划')
  await page.evaluate(() => (window.cloneFailure = ''))
  await by('预览克隆').click()
  await by('克隆并打开').click()
  await page.locator('.vault-btn[title="notes"]').waitFor()
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => window.syncState.config), {
    url: 'git@github.com:example/notes.git',
    branch: 'writing',
    idle: 5,
    interval: 30,
    paused: true,
  })
  assert.equal(
    await page.evaluate(() => window.calls.some((c) => c.sync?.op === 'push' || c.action === 'pick')),
    false,
  )
})

async function openSyncSpace(t, options = {}) {
  const ui = await syncUI(t, true)
  const { page } = ui
  await page.evaluate((opts) => {
    window.openSync = {
      url: 'https://github.com/example/notes.git',
      branch: 'main',
      paused: !!opts.paused,
      interval: 30,
      idle: 5,
    }
    window.holdPlan = !opts.offline
    window.offline = opts.offline
    window.upToDate = opts.upToDate
    window.syncFiles = [{ path: '笔记.md', kind: 'download' }]
  }, options)
  await page.locator('.vault-btn').click()
  await page.locator('.workspace-open[title="/文稿/选题"]').click()
  await page.locator('.vault-btn[title="选题"]').waitFor()
  await page.locator('.ProseMirror h1').waitFor()
  return ui
}

test('GitHub opening notice allows editing and rejects a stale download after auto-save, rechecking conflicts', async (t) => {
  const { page, indicator, calls, by } = await openSyncSpace(t)
  const toast = page.locator('.opening-sync')
  await toast.waitFor()
  assert.match(await toast.innerText(), /正在同步「选题」/)
  const box = await toast.boundingBox()
  assert.ok(box.x > 350 && box.y > 300)
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' 本地新增')
  await page.clock.fastForward(900)
  await page.waitForFunction(() =>
    window.calls.some((c) => c.action === 'write' && c.text.includes('本地新增')),
  )
  await page.evaluate(() => {
    window.holdPlan = false
    window.syncFiles = [{ path: '笔记.md', kind: 'conflict', local: '本地新增', remote: '另一台电脑' }]
    window.resumePlan()
  })
  await toast.waitFor({ state: 'detached' })
  assert.equal((await calls()).includes('apply'), false)
  await page.clock.fastForward(3500)
  await page.getByRole('button', { name: /有待确认的文件/ }).waitFor()
  assert.equal((await calls()).filter((c) => c === 'plan').length, 2)
  assert.equal((await calls()).includes('apply'), false)
  assert.match(await page.locator('.ProseMirror h1').innerText(), /本地新增/)
  await indicator.click()
  await by('查看待确认的文件').click()
  assert.equal(await page.getByLabel('解决冲突 笔记.md').inputValue(), 'both')
  await page.getByLabel('解决冲突 笔记.md').selectOption('remote')
  await page.keyboard.press('Escape')
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' 第二次修改')
  await page.evaluate(
    () =>
      (window.syncFiles = [{ path: '笔记.md', kind: 'conflict', local: '第二次修改', remote: '另一台电脑' }]),
  )
  await page.clock.fastForward(950)
  await page.clock.fastForward(3400)
  await page.waitForFunction(() => window.calls.filter((c) => c.sync?.op === 'plan').length === 3)
  await indicator.click()
  await by('查看待确认的文件').click()
  assert.equal(await page.locator('.sync-diff pre').first().innerText(), '第二次修改')
  assert.equal(await page.getByLabel('解决冲突 笔记.md').inputValue(), 'both')
  await by('确认并同步').click()
  await page.locator('dialog').waitFor({ state: 'detached' })
  assert.equal((await calls()).filter((c) => c === 'apply').length, 1)
  assert.equal(
    await page.evaluate(() => window.calls.find((c) => c.sync?.op === 'apply').sync.choices['笔记.md']),
    'both',
  )
})

test('GitHub opening notice ends on success and stays out of subsequent background checks', async (t) => {
  const { page, calls } = await openSyncSpace(t, { upToDate: true })
  await page.locator('.opening-sync').waitFor()
  await page.evaluate(() => {
    window.resumePlan()
    window.resumePlan = null
  })
  await page.locator('.opening-sync').waitFor({ state: 'detached' })
  await page.evaluate(() => window.dispatchEvent(new Event('znote:wake')))
  await page.waitForFunction(() => !!window.resumePlan)
  assert.equal(await page.locator('.opening-sync').count(), 0)
  await page.evaluate(() => window.resumePlan())
  assert.equal((await calls()).includes('apply'), false)
})
test('GitHub paused spaces skip opening sync and offline spaces remain editable', async (t) => {
  const { page, calls } = await openSyncSpace(t, { paused: true })
  await page.clock.fastForward(3500)
  assert.equal((await calls()).includes('plan'), false)
  assert.equal(await page.locator('.opening-sync').count(), 0)
  const offline = await openSyncSpace(t, { offline: true })
  await offline.page.getByRole('button', { name: /同步未完成/ }).waitFor()
  assert.equal(await offline.page.locator('.opening-sync').count(), 0)
  await offline.page.locator('.ProseMirror h1').click()
  await offline.page.keyboard.insertText('离线编辑')
  assert.match(await offline.page.locator('.ProseMirror h1').innerText(), /离线编辑/)
})

test('GitHub review rechecks an edit made just before opening the conflict dialog', async (t) => {
  const { page, by } = await openSyncSpace(t)
  await page.waitForFunction(() => !!window.resumePlan)
  await page.evaluate(() => {
    window.holdPlan = false
    window.resumePlan()
  })
  await page.getByRole('button', { name: /GitHub 同步 · 已同步/ }).waitFor()
  await page.evaluate(() => {
    window.syncFiles = [{ path: '笔记.md', kind: 'conflict', local: '上次的修改', remote: '远端版本' }]
    window.dispatchEvent(new Event('znote:wake'))
  })
  await page.getByRole('button', { name: /有待确认的文件/ }).waitFor()
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.insertText('新增内容')
  await page.evaluate(() => {
    window.syncFiles = [{ path: '笔记.md', kind: 'conflict', local: '新增内容', remote: '远端版本' }]
    document.querySelector('.sync-button > button').click()
  })
  await by('查看待确认的文件').click()
  assert.equal(await page.locator('.sync-diff pre').first().textContent(), '新增内容')
  const last = await page.evaluate(() =>
    window.calls
      .filter((c) => c.action === 'write' || c.action === 'sync')
      .slice(-2)
      .map((c) => c.sync?.op || c.action),
  )
  assert.deepEqual(last, ['write', 'plan'])
})

test('a new window stays blank until the user opens a folder and cancel leaves it ready', async (t) => {
  const { page, menu } = await desktop(t, false, true)
  const startup = await page.evaluate(() => window.calls.map((c) => c.action))
  assert.equal(await page.title(), 'Znote')
  assert.equal(
    startup.some((a) => ['pick', 'read', 'list', 'sync', 'workspace', 'sample', 'saveWorkspace'].includes(a)),
    false,
  )
  assert.equal(await page.locator('.sidebar, .tabs, .sync-button').count(), 0)
  await menu()
  assert.equal(await page.getByText(/当前空间 ·/).count(), 0)
  assert.equal(await page.getByText('同步设置', { exact: true }).count(), 0)
  await page.getByRole('button', { name: '新建窗口', exact: true }).click()
  await page.waitForFunction(() => window.calls.some((c) => c.action === 'newWindow' && c.path === ''))
  await page.locator('.blank .primary').click()
  await page.waitForFunction(() => window.calls.some((c) => c.action === 'pick'))
  assert.ok(await page.locator('.blank .primary').isVisible())
  assert.equal(await page.evaluate(() => window.calls.some((c) => c.action === 'saveWorkspace')), false)
  await page.evaluate(() => (window.picked = '/论文/research'))
  await page.keyboard.press(apple ? 'Meta+o' : 'Control+o')
  await page.locator('.ProseMirror h1').waitFor()
  assert.equal(await page.locator('.vault-btn .name').innerText(), 'research')
  assert.ok(await page.locator('.sidebar').isVisible())
  assert.equal(await page.evaluate(() => window.calls.filter((c) => c.action === 'pick').length), 2)
})

test('an empty window opens the selected workspace in place and restores its last note', async (t) => {
  const { page, menu } = await desktop(t, false, true)
  await menu()
  await page.getByTitle('/论文/research').click()
  await page.locator('.sidebar .vault-btn[title="research"]').waitFor()
  assert.equal(await page.locator('.ProseMirror h1').innerText(), '研究计划')
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls.filter((c) => ['workspace', 'newWindow', 'pick'].includes(c.action)),
    ),
    [{ action: 'workspace', path: '/论文/research', token: '1' }],
  )
})

test('selecting a workspace leaves standalone Markdown open in its original window', async (t) => {
  const { page, menu } = await desktop(t, false, true)
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('znote:open', { detail: ['/临时/读书.md'] })),
  )
  await page.locator('.ProseMirror h1').click()
  await page.keyboard.insertText('独立文件')
  await page.locator('.save-text').click()
  await page.waitForFunction(() =>
    window.calls.some(
      (c) => c.action === 'write' && c.path === '/临时/读书.md' && c.text.includes('独立文件'),
    ),
  )
  await page.evaluate(() => window.znoteClose())
  assert.equal(
    await page.evaluate(() =>
      window.calls.some((c) => ['saveWorkspace', 'sync', 'pick', 'list'].includes(c.action)),
    ),
    false,
  )
  await menu()
  await page.getByTitle('/论文/research').click()
  assert.match(await page.locator('.ProseMirror h1').innerText(), /独立文件/)
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls.filter((c) => ['workspace', 'newWindow', 'pick'].includes(c.action)),
    ),
    [{ action: 'newWindow', path: '/论文/research', token: '1' }],
  )
})
