import { useEffect, useRef, useState } from 'react'
import type { Attachment, Effort, ImSnapshot, Part, PluginView, Settings, SettingsUpdate, SopEntry, SopMatch } from '@shared/types'
import { AttachmentChip } from './MessageList'
import { fileToImage, uid } from '../util'
import {
  IconArrowUp,
  IconCheck,
  IconChats,
  IconChevronDown,
  IconGlobe,
  IconMonitor,
  IconPage,
  IconPaperclip,
  IconPlug,
  IconPlus,
  IconSparkle,
  IconStop,
  IconTarget,
  IconX
} from './icons'

export const CLAUDE_MODELS: Array<{ id: string; name: string; note: string }> = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', note: '默认，日常和复杂工作' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', note: '更快' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', note: '最快，适合简单问题' },
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', note: '最强，费用更高' }
]
export const EFFORTS: Array<{ id: Effort; name: string }> = [
  { id: 'low', name: '低' },
  { id: 'medium', name: '中' },
  { id: 'high', name: '高' },
  { id: 'xhigh', name: '更高' },
  { id: 'max', name: '最高' }
]

export const BUILTINS = [
  { id: 'builtin:browser', name: '浏览器', note: '读网页、点按钮、填表', icon: <IconGlobe size={15} /> },
  { id: 'builtin:im', name: 'IM 助手', note: '读右侧聊天，把回复放进输入框', icon: <IconChats size={15} /> }
]

function useOutside(open: boolean, close: () => void): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) close()
    }
    window.addEventListener('mousedown', h)
    return () => window.removeEventListener('mousedown', h)
  }, [open, close])
  return ref
}

export function modelName(s: Settings | null): string {
  if (!s) return ''
  if (s.provider === 'openai') return s.openai.model
  if (s.provider === 'deepseek') return s.deepseek.model
  return CLAUDE_MODELS.find((m) => m.id === s.anthropic.model)?.name ?? s.anthropic.model
}

/**
 * The message box, in the style of the ChatGPT Mac app: a + menu (files, page, element, computer use),
 * the model picker, plugins for this conversation, and the live IM chat as context.
 */
export function Composer(props: {
  running: boolean
  attachments: Attachment[]
  setAttachments: (a: Attachment[]) => void
  computerUse: boolean
  onToggleComputerUse: () => void
  settings: Settings | null
  onSaveSettings: (u: SettingsUpdate) => Promise<void>
  plugins: PluginView[]
  disabledPlugins: string[]
  onTogglePlugin: (id: string) => void
  onManagePlugins: () => void
  imChat: ImSnapshot | null
  imContext: boolean
  onToggleImContext: () => void
  placeholder: string
  big?: boolean
  onSend: (parts: Part[]) => void
  onStop: () => void
  focusKey?: unknown
  /** A saved SOP the user chose from the hint above the box. */
  onUseSop?: (entry: SopEntry, text: string) => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const [sopHint, setSopHint] = useState<SopMatch | null>(null)
  const [sopOff, setSopOff] = useState<string | null>(null)
  const [menu, setMenu] = useState<'' | 'plus' | 'model' | 'plugins'>('')
  const composing = useRef(false)
  const ta = useRef<HTMLTextAreaElement>(null)
  const close = (): void => setMenu('')
  const menuRef = useOutside(!!menu, close)
  const { attachments, setAttachments, settings } = props

  useEffect(() => {
    ta.current?.focus()
  }, [props.focusKey])
  // Other parts of the app (a reply card's "edit", the IM panel) can prefill the box.
  useEffect(() => {
    const h = (e: Event): void => {
      setText((e as CustomEvent<string>).detail)
      ta.current?.focus()
    }
    const f = (): void => ta.current?.focus()
    window.addEventListener('wren:prefill', h)
    window.addEventListener('wren:composer-focus', f)
    return () => {
      window.removeEventListener('wren:prefill', h)
      window.removeEventListener('wren:composer-focus', f)
    }
  }, [])

  // A saved SOP whose title or trigger words are in what's being typed: offer it, never attach by itself.
  const hasSop = attachments.some((a) => a.kind === 'file' && a.id.startsWith('sop-'))
  useEffect(() => {
    if (!props.onUseSop || hasSop || text.trim().length < 4) {
      setSopHint(null)
      return
    }
    let live = true
    const t = setTimeout(() => {
      void window.wren.sop.match(text).then((m) => live && setSopHint(m[0] && m[0].entry.id !== sopOff ? m[0] : null))
    }, 350)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [text, hasSop, sopOff, props.onUseSop])

  const send = (): void => {
    if (props.running) return
    const t = text.trim()
    if (!t && attachments.length === 0) return
    const parts: Part[] = [
      ...attachments.map((a) => ({ type: 'attachment' as const, attachment: a })),
      ...(t ? [{ type: 'text' as const, text: t }] : [])
    ]
    props.onSend(parts)
    setText('')
    setAttachments([])
  }

  const addImages = async (files: File[]): Promise<void> => {
    const added: Attachment[] = []
    for (const f of files) added.push({ kind: 'image', id: uid(), label: f.name || '图片', image: await fileToImage(f) })
    setAttachments([...attachments, ...added])
  }

  const pickFiles = async (): Promise<void> => {
    close()
    try {
      const files = await window.wren.files.pick()
      if (files.length) setAttachments([...attachments, ...files])
    } catch (e) {
      alert(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }
  const attachPage = async (): Promise<void> => {
    close()
    try {
      setAttachments([...attachments, await window.wren.browser.pageAttachment()])
    } catch (e) {
      alert(String((e as Error).message))
    }
  }
  const pickElement = async (): Promise<void> => {
    close()
    const a = await window.wren.browser.pick().catch(() => null)
    if (a) setAttachments([...attachments, a])
  }

  const off = new Set(props.disabledPlugins)
  const activePlugins = props.plugins.filter((p) => p.enabled && !off.has(p.id)).length + BUILTINS.filter((b) => !off.has(b.id)).length
  const imOff = off.has('builtin:im')
  const canSend = !!text.trim() || attachments.length > 0

  return (
    <div className={`composer ${props.big ? 'big' : ''}`} ref={menuRef}>
      {(attachments.length > 0 || (props.imChat && !imOff) || sopHint) && (
        <div className="composer-chips">
          {sopHint && (
            <span className="chip sop-chip">
              <button
                className="sop-chip-use"
                title={sopHint.entry.goal || '附上这份 SOP，按它的步骤和检查来做'}
                onClick={async () => {
                  const t = await window.wren.sop.read(sopHint.entry.id)
                  if (t) props.onUseSop?.(sopHint.entry, t)
                  setSopHint(null)
                }}
              >
                <IconSparkle size={13} />
                <span className="chip-label">按 SOP 做：{sopHint.entry.title}</span>
              </button>
              <button className="sop-chip-x" title="这次不用" onClick={() => (setSopOff(sopHint.entry.id), setSopHint(null))}>
                <IconX size={12} />
              </button>
            </span>
          )}
          {props.imChat && !imOff && (
            <button
              className={`chip im-chip ${props.imContext ? 'on' : 'off'}`}
              onClick={props.onToggleImContext}
              title={props.imContext ? '发送时附上右侧当前聊天（点一下不带）' : '发送时不附聊天（点一下带上）'}
            >
              <IconChats size={14} />
              <span className="chip-label">
                {props.imChat.app} · {props.imChat.chatTitle || '当前聊天'}
              </span>
              {props.imContext ? <IconCheck size={13} /> : <IconX size={13} />}
            </button>
          )}
          {attachments.map((a) => (
            <AttachmentChip key={a.id} attachment={a} onRemove={() => setAttachments(attachments.filter((x) => x.id !== a.id))} />
          ))}
        </div>
      )}
      <textarea
        ref={ta}
        value={text}
        placeholder={props.placeholder}
        rows={Math.min(10, Math.max(props.big ? 2 : 1, text.split('\n').length))}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
          if (!files.length) return
          e.preventDefault()
          void addImages(files)
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'))
          if (!files.length) return
          e.preventDefault()
          void addImages(files)
        }}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => (composing.current = false)}
        onKeyDown={(e) => {
          // Enter while an IME is composing (pinyin) confirms the candidate; it must not send.
          if (e.key === 'Enter' && !e.shiftKey && !composing.current && !e.nativeEvent.isComposing) {
            e.preventDefault()
            send()
          }
        }}
      />
      <div className="composer-bar">
        <div className="menu-anchor">
          <button className="round" title="添加" onClick={() => setMenu(menu === 'plus' ? '' : 'plus')}>
            <IconPlus size={18} />
          </button>
          {menu === 'plus' && (
            <div className="menu up">
              <button onClick={() => void pickFiles()}>
                <IconPaperclip size={15} /> 添加文件或图片
              </button>
              <button onClick={() => void attachPage()}>
                <IconPage size={15} /> 附加右侧网页
              </button>
              <button onClick={() => void pickElement()}>
                <IconTarget size={15} /> 选取网页元素
              </button>
              <div className="menu-sep" />
              <button
                onClick={() => {
                  close()
                  props.onToggleComputerUse()
                }}
              >
                <IconMonitor size={15} /> 电脑控制 <span className="spacer" />
                {props.computerUse && <IconCheck size={14} />}
              </button>
            </div>
          )}
        </div>

        <div className="menu-anchor">
          <button className={`pill ${activePlugins ? '' : 'dim'}`} onClick={() => setMenu(menu === 'plugins' ? '' : 'plugins')} title="这个对话可以用的插件">
            <IconPlug size={15} /> 插件 <span className="pill-count">{activePlugins}</span>
          </button>
          {menu === 'plugins' && (
            <div className="menu up wide">
              <div className="menu-title">这个对话可以用</div>
              {BUILTINS.map((b) => (
                <label key={b.id} className="menu-check">
                  <span className="menu-icon">{b.icon}</span>
                  <span className="menu-text">
                    <span>{b.name}</span>
                    <span className="muted">{b.note}</span>
                  </span>
                  <input type="checkbox" checked={!off.has(b.id)} onChange={() => props.onTogglePlugin(b.id)} />
                </label>
              ))}
              {props.plugins.map((p) => (
                <label key={p.id} className={`menu-check ${p.enabled ? '' : 'dim'}`}>
                  <span className="menu-icon">{p.icon}</span>
                  <span className="menu-text">
                    <span>
                      {p.name} <span className={`status-dot ${p.status.state}`} />
                    </span>
                    <span className="muted">{p.enabled ? `${p.status.tools.length} 个工具` : '已在插件页关闭'}</span>
                  </span>
                  <input type="checkbox" disabled={!p.enabled} checked={p.enabled && !off.has(p.id)} onChange={() => props.onTogglePlugin(p.id)} />
                </label>
              ))}
              <div className="menu-sep" />
              <button
                onClick={() => {
                  close()
                  props.onManagePlugins()
                }}
              >
                <IconPlus size={15} /> 添加或管理插件
              </button>
            </div>
          )}
        </div>
        {props.computerUse && (
          <button className="pill on" onClick={props.onToggleComputerUse} title="电脑控制已打开（点一下关闭）">
            <IconMonitor size={15} /> 电脑控制
          </button>
        )}

        <span className="spacer" />

        <div className="menu-anchor">
          <button className="model-btn" onClick={() => setMenu(menu === 'model' ? '' : 'model')}>
            {modelName(settings)}
            {settings?.provider === 'anthropic' && <span className="muted"> {EFFORTS.find((e) => e.id === settings.anthropic.effort)?.name}</span>}
            <IconChevronDown size={14} />
          </button>
          {menu === 'model' && settings && (
            <div className="menu up right wide">
              {settings.provider === 'anthropic' ? (
                <>
                  <div className="menu-title">模型</div>
                  {CLAUDE_MODELS.map((m) => (
                    <button
                      key={m.id}
                      onClick={() => void props.onSaveSettings({ anthropic: { model: m.id } })}
                      className={settings.anthropic.model === m.id ? 'sel' : ''}
                    >
                      <span className="menu-text">
                        <span>{m.name}</span>
                        <span className="muted">{m.note}</span>
                      </span>
                      {settings.anthropic.model === m.id && <IconCheck size={14} />}
                    </button>
                  ))}
                  <div className="menu-sep" />
                  <div className="menu-title">思考力度</div>
                  <div className="effort-row">
                    {EFFORTS.map((e) => (
                      <button
                        key={e.id}
                        className={settings.anthropic.effort === e.id ? 'sel' : ''}
                        onClick={() => void props.onSaveSettings({ anthropic: { effort: e.id } })}
                      >
                        {e.name}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <div className="menu-title">
                  {settings.provider === 'deepseek' ? 'DeepSeek' : 'OpenAI 兼容'}：{settings[settings.provider].model}（在设置里修改）
                </div>
              )}
            </div>
          )}
        </div>

        {props.running ? (
          <button className="send stop" onClick={props.onStop} title="停止">
            <IconStop size={16} />
          </button>
        ) : (
          <button className="send" onClick={send} disabled={!canSend} title="发送（Enter）">
            <IconArrowUp size={17} />
          </button>
        )}
      </div>
    </div>
  )
}
