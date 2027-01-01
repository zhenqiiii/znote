import { useEffect, useState } from 'react'
import { CodeXml, Monitor, Play, RotateCw, Square } from 'lucide-react'
import type { LocalDoc, Mode } from './document'
import { asDataURL, base, external, isImage, readHtmlAsset, relativePath, type FileData } from './files'
import { Tool } from './ui'

// Resolve declared resources once, before rendering. The frame cannot request files from the host.
async function preparePage(doc: LocalDoc, interactive: boolean, signal: AbortSignal) {
  const page = new DOMParser().parseFromString(doc.text, 'text/html')
  const path = doc.path
  const root = external(path) ? base(path) : path
  const cache = new Map<string, FileData | undefined>()
  let budget = 32 * 1024 * 1024
  async function read(file: string) {
    signal.throwIfAborted()
    if (budget <= 0) return
    if (!cache.has(file)) {
      if (cache.size >= 256) return
      cache.set(file, await readHtmlAsset(doc.folder, path, file).catch(() => undefined))
    }
    // The same image can be inlined many times. Count every copy in the rendered page.
    const data = cache.get(file)
    if (data) budget -= data.size
    return budget >= 0 ? data : undefined
  }

  async function image(src: string, from: string) {
    if (/^data:image\//i.test(src) || src.startsWith('#')) return src
    const file = relativePath(from, src)
    if (!file || (!isImage(file) && !/\.svg$/i.test(file))) return ''
    const data = await read(file)
    if (data?.kind === 'image') return data.content
    if (data?.kind === 'text' && /\.svg$/i.test(file))
      return asDataURL(new Blob([data.content], { type: 'image/svg+xml' }))
    return ''
  }

  async function styles(css: string, from: string) {
    let result = '',
      index = 0
    for (const match of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')]*))\s*\)/gi)) {
      const src = (match[1] ?? match[2] ?? match[3]).trim()
      if (/^(?:data:|#)/i.test(src)) continue
      const url = await image(src, from)
      result += css.slice(index, match.index) + 'url("' + url + '")'
      index = match.index! + match[0].length
    }
    return result + css.slice(index)
  }

  for (const el of page.querySelectorAll('base,meta[http-equiv],iframe,object,embed,frame')) el.remove()
  // A fragment inside srcdoc would otherwise resolve against the editor's URL.
  for (const el of page.querySelectorAll('a[href^="#"]'))
    el.setAttribute('href', 'about:srcdoc' + el.getAttribute('href'))
  for (const el of page.querySelectorAll('script')) {
    if (!interactive) {
      el.remove()
      continue
    }
    const src = el.getAttribute('src')
    if (src == null) continue
    const file = relativePath(root, src)
    const data = file && /\.m?js$/i.test(file) ? await read(file) : undefined
    if (data?.kind !== 'text') el.remove()
    else el.src = await asDataURL(new Blob([data.content], { type: 'text/javascript;charset=utf-8' }))
  }
  for (const el of page.querySelectorAll('style')) el.textContent = await styles(el.textContent ?? '', root)
  for (const el of page.querySelectorAll('link')) {
    const file = relativePath(root, el.getAttribute('href') ?? '')
    if (el.relList.contains('stylesheet') && file && /\.css$/i.test(file)) {
      const data = await read(file)
      if (data?.kind === 'text') {
        const style = page.createElement('style')
        style.media = el.media
        style.textContent = (await styles(data.content, file)).replace(/<\/style/gi, '<\\/style')
        el.replaceWith(style)
        continue
      }
    }
    el.remove()
  }
  for (const el of page.querySelectorAll('[style]'))
    el.setAttribute('style', await styles(el.getAttribute('style')!, root))
  for (const el of page.querySelectorAll('[srcset]')) {
    if (el.localName === 'img' && !el.hasAttribute('src'))
      el.setAttribute('src', el.getAttribute('srcset')!.trim().split(/\s+/)[0].replace(/,$/, ''))
    el.removeAttribute('srcset')
  }
  for (const el of page.querySelectorAll('img[src],input[type=image][src],image[href],video[poster]')) {
    const attr = el.hasAttribute('poster') ? 'poster' : el.localName === 'image' ? 'href' : 'src'
    const url = await image(el.getAttribute(attr)!, root)
    if (url) el.setAttribute(attr, url)
    else el.removeAttribute(attr)
  }

  const policy = page.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'" +
    (interactive ? "; script-src 'unsafe-inline' data:" : '')
  page.head.prepend(policy)
  return '<!doctype html>' + page.documentElement.outerHTML
}

export function HtmlPreview({ doc }: { doc: LocalDoc }) {
  const [content, setContent] = useState<string>()
  const [failed, setFailed] = useState(false)
  const { interactive } = doc
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    preparePage(doc, interactive, signal).then(
      (html) => {
        if (!signal.aborted) setContent(html)
      },
      () => {
        if (!signal.aborted) setFailed(true)
      },
    )
    return () => controller.abort()
  }, [doc, interactive])

  if (failed) return <div className="blank">无法预览此网页，请切换到源码查看。</div>
  if (content == null) return <div className="blank">正在加载网页…</div>
  if (!interactive)
    return <iframe title="HTML 静态预览" sandbox="" referrerPolicy="no-referrer" srcDoc={content} />
  // The destination has an opaque origin. It receives only this prepared page, once.
  return (
    <iframe
      title="HTML 交互预览"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      src="./interactive.html"
      onLoad={(event) => event.currentTarget.contentWindow?.postMessage(content, '*')}
    />
  )
}

export function HtmlControls({
  doc,
  change,
  reload,
}: {
  doc: LocalDoc
  change: (m: Mode) => void
  reload: () => void
}) {
  const preview = doc.mode === 'preview'
  return (
    <div className="writing-controls">
      <div className="modes">
        {preview && (
          <>
            <Tool
              label={doc.interactive ? '关闭交互' : '开启交互（仅限可信的 HTML）'}
              icon={doc.interactive ? Square : Play}
              on={doc.interactive}
              onClick={() => doc.toggleInteraction()}
            >
              <span>{doc.interactive ? '关闭交互' : '开启交互'}</span>
            </Tool>
            <Tool label="刷新网页" icon={RotateCw} onClick={reload} />
          </>
        )}
        <Tool
          label={preview ? 'HTML 源码' : '网页预览'}
          icon={preview ? CodeXml : Monitor}
          onClick={() => change(preview ? 'source' : 'preview')}
        >
          <span>{preview ? '源码' : '预览'}</span>
        </Tool>
      </div>
    </div>
  )
}
