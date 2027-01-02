import { shortcut, redoKeys } from './platform'
import { memo, useEffect, useReducer, useState } from 'react'
import type { Editor } from '@tiptap/core'
import {
  AlignLeft,
  Bold,
  Braces,
  ChevronDown,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Image,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  Strikethrough,
  Subscript,
  Superscript,
  Table2,
  Underline,
  Undo2,
  Baseline,
  Plus,
  Trash2,
  Eraser,
  Workflow,
  CodeXml,
  BookOpen,
  PencilLine,
} from 'lucide-react'
import { SelectionBar } from './SelectionBar'
import { Menu, Modal, Tool } from './ui'
import type { Mode } from './document'
import { colors } from './noteColors'

function LinkDialog({ editor, close }: { editor: Editor; close: () => void }) {
  const old = editor.getAttributes('link').href || ''
  const [url, setURL] = useState(old)
  const [error, setError] = useState('')
  const link = () => {
    const href = url.trim()
    if (!href || /^(?!https?:)[a-z][\w+.-]*:/i.test(href) || /[\s<>]/.test(href)) {
      setError('请输入网页地址或相对路径。路径中的空格请写成 %20。')
      return
    }
    close()
    const chain = editor.chain().focus().extendMarkRange('link')
    if (editor.state.selection.empty && !old) {
      chain.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run()
    } else chain.setLink({ href }).run()
  }
  return (
    <Modal title="插入链接" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          link()
        }}
      >
        <input
          aria-label="链接地址"
          placeholder="https:// 或相对路径"
          value={url}
          onChange={(e) => setURL(e.target.value)}
        />
        {error && <p className="warning">{error}</p>}
        <footer>
          {old && (
            <button
              type="button"
              className="left"
              onClick={() => {
                editor.chain().focus().extendMarkRange('link').unsetLink().run()
                close()
              }}
            >
              移除链接
            </button>
          )}
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="primary">确定</button>
        </footer>
      </form>
    </Modal>
  )
}

export const Toolbar = memo(function Toolbar({ editor: e }: { editor: Editor }) {
  const [, redraw] = useReducer((v) => v + 1, 0)
  const [menu, set] = useState('')
  const show = (id: string) => () => set(menu === id ? '' : id)
  const close = () => set('')
  useEffect(() => {
    const changed = () => {
      if (!e.state.selection.empty) redraw()
    }
    e.on('transaction', changed)
    return () => {
      e.off('transaction', changed)
    }
  }, [e])
  const heading = e.getAttributes('heading').level
  const sizeName = heading ? '标题 ' + heading : e.isActive('codeBlock') ? '代码块' : '正文'
  const run = () => e.chain().focus(null, { scrollIntoView: false })
  return (
    <SelectionBar editor={e} reset={close}>
      <div className="cluster pop">
        <Tool label="段落样式" className="blocktype" onClick={show('type')}>
          {sizeName}
          <ChevronDown size={13} />
        </Tool>
        {menu === 'type' && (
          <Menu close={close}>
            <button onClick={() => run().setParagraph().run()}>
              <AlignLeft />
              正文
            </button>
            {([1, 2, 3] as const).map((level) => {
              const Icon = [Heading1, Heading2, Heading3][level - 1]
              return (
                <button key={level} onClick={() => run().setHeading({ level }).run()}>
                  <Icon />
                  标题 {level}
                </button>
              )
            })}
            <hr />
            <button onClick={() => run().toggleCodeBlock().run()}>
              <Braces />
              代码块
            </button>
            <button onClick={() => run().clearNodes().unsetAllMarks().run()}>
              <Eraser />
              清除格式
            </button>
          </Menu>
        )}
      </div>
      <div className="cluster">
        <Tool
          label={'加粗 (' + shortcut('B') + ')'}
          icon={Bold}
          on={e.isActive('bold')}
          onClick={() => run().toggleBold().run()}
        />
        <Tool
          label={'斜体 (' + shortcut('I') + ')'}
          icon={Italic}
          on={e.isActive('italic')}
          onClick={() => run().toggleItalic().run()}
        />
        <Tool
          label={'下划线 (' + shortcut('U') + ')'}
          icon={Underline}
          on={e.isActive('underline')}
          onClick={() => run().toggleUnderline().run()}
        />
        <Tool
          label="删除线"
          icon={Strikethrough}
          on={e.isActive('strike')}
          onClick={() => run().toggleStrike().run()}
        />
        <Tool
          label="上标"
          icon={Superscript}
          on={e.isActive('textPosition', { tag: 'sup' })}
          onClick={() => run().toggleMark('textPosition', { tag: 'sup' }).run()}
        />
        <Tool
          label="下标"
          icon={Subscript}
          on={e.isActive('textPosition', { tag: 'sub' })}
          onClick={() => run().toggleMark('textPosition', { tag: 'sub' }).run()}
        />
        <Tool label="行内代码" icon={Code} on={e.isActive('code')} onClick={() => run().toggleCode().run()} />
        <div className="pop">
          <Tool label="文字颜色" icon={Baseline} on={e.isActive('ink')} onClick={show('color')}>
            <ChevronDown size={11} />
          </Tool>
          {menu === 'color' && (
            <Menu close={close} className="palette">
              <small>文字颜色</small>
              <div>
                {colors.map(([label, color]) => (
                  <button
                    key={color}
                    title={label}
                    aria-label={label}
                    data-ink={color}
                    style={{ color }}
                    onClick={() =>
                      run()
                        .setMark('ink', { style: 'color: ' + color })
                        .run()
                    }
                  >
                    A
                  </button>
                ))}
              </div>
              <small>高亮颜色</small>
              <div>
                {colors.map(([label, , color]) => (
                  <button
                    key={color}
                    title={label + '高亮'}
                    aria-label={label + '高亮'}
                    data-highlight={color}
                    style={{ backgroundColor: color }}
                    onClick={() =>
                      run()
                        .setMark('highlight', { style: 'background-color: ' + color })
                        .run()
                    }
                  />
                ))}
              </div>
              <hr />
              <button onClick={() => run().unsetMark('ink').unsetMark('highlight').run()}>
                <Eraser />
                清除颜色和高亮
              </button>
            </Menu>
          )}
        </div>
        <Tool
          label="高亮"
          icon={Highlighter}
          className="marker"
          on={e.isActive('highlight')}
          onClick={() => run().toggleMark('highlight').run()}
        />
      </div>
      <div className="cluster">
        <Tool
          label="无序列表"
          icon={List}
          on={e.isActive('bulletList')}
          onClick={() => run().toggleBulletList().run()}
        />
        <Tool
          label="有序列表"
          icon={ListOrdered}
          on={e.isActive('orderedList')}
          onClick={() => run().toggleOrderedList().run()}
        />
        <Tool
          label="待办清单"
          icon={ListChecks}
          on={e.isActive('taskList')}
          onClick={() => run().toggleTaskList().run()}
        />
        <Tool
          label="引用"
          icon={Quote}
          on={e.isActive('blockquote')}
          onClick={() => run().toggleBlockquote().run()}
        />
      </div>
      <div className="cluster">
        <Tool label="链接" icon={Link2} on={e.isActive('link')} onClick={show('link')} />
        <Tool label="清除文字格式" icon={Eraser} onClick={() => run().unsetAllMarks().run()} />
      </div>
      {menu === 'link' && <LinkDialog editor={e} close={close} />}
    </SelectionBar>
  )
})

export function InsertMenu({ editor: e, image }: { editor: Editor; image: () => void }) {
  const [menu, set] = useState('')
  const close = () => set('')
  const run = () => e.chain().focus()
  const table = e.isActive('table')
  return (
    <div className="pop insert">
      <Tool label="插入" size={15} icon={Plus} onClick={() => set(menu ? '' : 'insert')}>
        插入
      </Tool>
      {menu === 'insert' && (
        <Menu className="up" close={close}>
          <button onClick={image}>
            <Image />
            插入本地图片
          </button>
          {table ? (
            <>
              <button onClick={() => run().addRowAfter().run()}>
                <Plus />
                向下插入行
              </button>
              <button onClick={() => run().addColumnAfter().run()}>
                <Plus />
                向右插入列
              </button>
              <button onClick={() => run().deleteRow().run()}>
                <Minus />
                删除当前行
              </button>
              <button onClick={() => run().deleteColumn().run()}>
                <Minus />
                删除当前列
              </button>
              <button onClick={() => run().deleteTable().run()}>
                <Trash2 />
                删除表格
              </button>
            </>
          ) : (
            <button onClick={() => run().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>
              <Table2 />
              插入表格
            </button>
          )}
          <button onClick={() => setTimeout(() => set('link'), 0)}>
            <Link2 />
            插入链接
          </button>
          <button onClick={() => run().toggleTaskList().run()}>
            <ListChecks />
            待办清单
          </button>
          <button onClick={() => run().toggleCodeBlock().run()}>
            <Braces />
            代码块
          </button>
          <button
            onClick={() =>
              run()
                .insertContent({ type: 'codeBlock', attrs: { language: 'mermaid' } })
                .run()
            }
          >
            <Workflow />
            Mermaid 图表
          </button>
          <button onClick={() => run().setHorizontalRule().run()}>
            <Minus />
            分隔线
          </button>
          <hr />
          <button onClick={() => run().undo().run()} disabled={!e.can().undo()}>
            <Undo2 />
            撤销<kbd>{shortcut('Z')}</kbd>
          </button>
          <button onClick={() => run().redo().run()} disabled={!e.can().redo()}>
            <Redo2 />
            重做<kbd>{redoKeys}</kbd>
          </button>
        </Menu>
      )}
      {menu === 'link' && <LinkDialog editor={e} close={close} />}
    </div>
  )
}

export function ModeButtons({
  mode,
  change,
  limited,
}: {
  mode: Mode
  change: (m: Mode) => void
  limited: boolean
}) {
  return (
    <div className="modes">
      {mode !== 'rich' && !limited && (
        <Tool label="富文本编辑" icon={PencilLine} onClick={() => change('rich')}>
          编辑
        </Tool>
      )}
      <Tool
        label={mode === 'source' ? '退出源码' : 'Markdown 源码'}
        icon={CodeXml}
        on={mode === 'source'}
        onClick={() => change(mode === 'source' ? (limited ? 'preview' : 'rich') : 'source')}
      >
        <span>源码</span>
      </Tool>
      <Tool
        label={mode === 'preview' ? '退出阅读' : '阅读预览'}
        icon={BookOpen}
        on={mode === 'preview'}
        onClick={() => change(mode === 'preview' ? (limited ? 'source' : 'rich') : 'preview')}
      />
    </div>
  )
}
