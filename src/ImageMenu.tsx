import { useState, type MouseEvent } from 'react'
import { ArrowUpRight, Copy, FileSymlink, Pencil, ZoomIn } from 'lucide-react'
import { asDataURL, base, errorText, external, localPath, readImage } from './files'
import { imageTarget, refreshImages, type ImageTarget } from './noteImage'
import { canvasBlob, editableFormat } from './imageDrawing'
import { native, revealLabel } from './platform'
import type { Session } from './session'
import { Menu, Modal } from './ui'
import { ImageEditor } from './ImageEditor'

async function load(content: string) {
  const image = new Image()
  image.src = content
  await image.decode()
  if (!image.naturalWidth || image.naturalWidth * image.naturalHeight > 16777216)
    throw new Error('图片超过画布支持的大小，原图未修改。')
  return image
}

async function copyPicture(target: ImageTarget) {
  const png = async () => {
    const image = await load(target.data.content)
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    canvas.getContext('2d')!.drawImage(image, 0, 0)
    return canvasBlob(canvas, 'image/png')
  }
  if (native) {
    const image = (await asDataURL(await png())).split(',')[1]
    await native.postMessage({ action: 'copyImage', image, token: target.folder.token })
  } else await navigator.clipboard.write([new ClipboardItem({ 'image/png': png() })])
}

async function fileAction(action: 'copyPath' | 'reveal', { note, path, folder }: ImageTarget) {
  if (!native) return navigator.clipboard.writeText(path)
  const args = external(note) ? { path: note, name: path } : { path }
  const result = await native.postMessage({ action, token: folder.token, ...args })
  if (result === false) throw new Error('无法复制路径。')
}

export function useImageMenu(
  session: Session | undefined,
  notify: (text: string) => void,
  refresh: () => void,
) {
  const [menu, setMenu] = useState<{ x: number; y: number; target: ImageTarget }>()
  const [view, setView] = useState<ImageTarget>()
  const [zoom, setZoom] = useState(false)
  const [edit, setEdit] = useState<{ target: ImageTarget; image: HTMLImageElement; format: string }>()
  const context = (event: MouseEvent) => {
    const item = event.target
    if (!(item instanceof Element)) return
    const el = item instanceof HTMLImageElement ? item : item.closest('.note-image')?.querySelector('img')
    if (!el || !el.closest('.area,.photo') || el.classList.contains('ProseMirror-separator')) return
    event.preventDefault()
    event.stopPropagation()
    const id = el.closest<HTMLElement>('.work')?.dataset.doc
    const doc = session?.layout.visible.find((d) => d.id === id)
    const target = doc && imageTarget(el, doc)
    if (!target) return notify('无法读取图片，请检查本地路径。')
    setMenu({ x: event.clientX, y: event.clientY, target })
  }
  function run(task: Promise<unknown>, success?: string) {
    task
      .then(() => {
        if (success) notify(success)
      })
      .catch((e) => notify(errorText(e)))
  }
  async function start(target: ImageTarget) {
    const { folder, note, path } = target
    const data = await readImage(folder, note, path)
    if (!data?.version) throw new Error('原图已移动或无法读取，请重新打开笔记。')
    if (data.version !== target.data.version) {
      refreshImages(target, data)
      const tab = session?.get(localPath(folder, path))
      if (tab) await session?.reload(tab)
    }
    const format = editableFormat(path, data.content)
    if (!format) throw new Error('目前可编辑静态 PNG 和 JPEG 图片，原图未修改。')
    const image = await load(data.content)
    setEdit({ target: { ...target, data }, image, format })
  }
  async function save(blob: Blob) {
    if (!edit || !session || edit.target.folder !== session.root) throw new Error('已切换笔记空间。')
    const { target } = edit
    const { folder, path, note, data } = target
    const content = await asDataURL(blob)
    const version = await folder.writeImage(path, blob, data.version, note)
    refreshImages(target, { kind: 'image', size: blob.size, content, version })
    const tab = session.get(localPath(folder, path))
    if (tab) await session.reload(tab)
    refresh()
    notify('已保存到原图')
  }
  const target = menu?.target
  const ui = (
    <>
      {menu && target && (
        <Menu at={menu} close={() => setMenu(undefined)} className="image-menu">
          <button onClick={() => run(start(target))}>
            <Pencil />
            编辑图片
          </button>
          <button
            onClick={() => {
              setZoom(false)
              setView(target)
            }}
          >
            <ZoomIn />
            查看大图
          </button>
          <hr />
          <button onClick={() => run(copyPicture(target), '已复制图片')}>
            <Copy />
            复制图片
          </button>
          <button onClick={() => run(fileAction('copyPath', target), '已复制路径')}>
            <FileSymlink />
            复制路径
          </button>
          {native && (
            <button onClick={() => run(fileAction('reveal', target))}>
              <ArrowUpRight />
              {revealLabel}
            </button>
          )}
        </Menu>
      )}
      {view && (
        <Modal title="查看大图" close={() => setView(undefined)}>
          <div
            className={'image-stage' + (zoom ? ' enlarged' : '')}
            onContextMenu={(e) => e.preventDefault()}
          >
            <img src={view.data.content} alt={base(view.path)} onClick={() => setZoom(!zoom)} />
          </div>
        </Modal>
      )}
      {edit && (
        <ImageEditor
          image={edit.image}
          path={edit.target.path}
          format={edit.format}
          close={() => setEdit(undefined)}
          save={save}
        />
      )}
    </>
  )
  return { context, ui, editing: !!edit }
}
