import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { ArrowLeft, FolderOpen } from 'lucide-react'
import { AttachmentSettings } from './AttachmentSettings'
import type { AttachmentLocation } from './attachments'

export type SettingsSection = 'files' | 'updates'

type Props = {
  appearance: ReactNode
  section: SettingsSection
  back: () => void
  hidden: boolean
  toggleHidden: () => void
  workspace: string
  note: string
  attachments: AttachmentLocation
  saveAttachments: (location: AttachmentLocation) => Promise<void>
  updates: ReactNode
}

export function SettingsPage(props: Props) {
  const content = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const page = content.current!
    page.focus({ preventScroll: true })
    if (props.section === 'updates') page.querySelector('.updates')?.scrollIntoView({ block: 'start' })
  }, [props.section])

  return (
    <main className="settings-page" aria-label="设置">
      <div className="top" data-drag>
        <button className="settings-back" onClick={props.back} title="返回 (Esc)">
          <ArrowLeft size={17} />
          {props.note ? '返回笔记' : '返回'}
        </button>
      </div>
      <div className="settings-scroll" tabIndex={-1} ref={content}>
        <div className="settings-content">
          <h1>设置</h1>
          {props.appearance}
          <section aria-labelledby="files-heading">
            <header>
              <h2 id="files-heading">
                <FolderOpen />
                文件与附件
              </h2>
            </header>
            <button
              className="settings-switch"
              role="switch"
              aria-checked={props.hidden}
              onClick={props.toggleHidden}
            >
              显示隐藏文件
              <span />
            </button>
            {props.workspace && (
              <AttachmentSettings
                workspace={props.workspace}
                note={props.note}
                current={props.attachments}
                save={props.saveAttachments}
              />
            )}
          </section>
          {props.updates || <small>浏览器预览版</small>}
        </div>
      </div>
    </main>
  )
}
