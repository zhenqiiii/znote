import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { readdir, readFile } from 'node:fs/promises'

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
  const raw = async (file, content) =>
    page.evaluate(
      async ({ file, content }) => {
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
        return (await handle.getFile()).text()
      },
      { file, content },
    )
  const create = async (name) => {
    await by('新建笔记 (' + labelKey + 'N)').click()
    await page.locator('dialog input').fill(name)
    await by('创建').click()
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

test('read and switch modes without rewriting a Markdown note', async (t) => {
  const { page, by, raw, editor } = await setup(t)
  const original = await readFile('samples/' + travel, 'utf8')
  await page.locator('.paper img[src^="data:image"]').waitFor()
  assert.equal(await editor.locator('mark').textContent(), '鸭川河畔')
  await by('Markdown 源码').click()
  await page.locator('.cm-content').waitFor()
  await by('阅读预览').click()
  await page.locator('.preview mark').waitFor()
  await by('富文本编辑').click()
  await editor.waitFor()
  await page.locator('button[title="旅行手记/旅行预算.csv"]').click()
  assert.match(await page.locator('.cm-content').innerText(), /日元/)
  await page.locator('button[title="旅行手记/京都秋色.jpg"]').click()
  await page.locator('.photo img').waitFor()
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
  await page.locator('dialog input').fill('周末')
  await by('创建').click()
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

test('insert a local image with a relative path from the bottom menu', async (t) => {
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
  assert.match(await raw('旅行手记/插图.md'), /\(旅途%20%282%29.jpg\)/)
  await page.reload()
  await page.locator('.ProseMirror img[src^="data:image"]').waitFor()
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

test('folder settings fit beside an empty directory at the minimum sidebar width', async (t) => {
  const { page, by } = await setup(t)
  await page.evaluate(() => {
    window.showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle('空目录', { create: true })
  })
  await page.getByText('打开文件夹', { exact: true }).click()
  await by('空目录').waitFor()
  const handle = await page.locator('.resize').boundingBox()
  await page.mouse.move(handle.x + handle.width / 2, 180)
  await page.mouse.down()
  await page.mouse.move(180, 180)
  await page.mouse.up()
  assert.equal((await page.locator('.sidebar').boundingBox()).width, 205)
  await by('文件夹设置').click()
  await checkMenu(page)
  await by('显示隐藏文件').click()
  await by('文件夹设置').click()
  await checkMenu(page)
  await by('刷新目录').click()
  await page.locator('.side-bottom .menu').waitFor({ state: 'detached' })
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
