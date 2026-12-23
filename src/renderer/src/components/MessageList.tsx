import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Attachment, ChatMessage, Part, ToolResultContent } from '@shared/types'
import { IconCheck, IconCopy, IconInsert } from './icons'

/** A ```reply block: a ready-to-send IM reply with Insert and Copy. */
function ReplyCard({ text }: { text: string }): React.JSX.Element {
  const [state, setState] = useState<'' | 'inserted' | 'copied'>('')
  const [err, setErr] = useState('')
  const flash = (s: 'inserted' | 'copied'): void => {
    setState(s)
    setTimeout(() => setState(''), 1800)
  }
  return (
    <div className="reply-card">
      <div className="reply-text">{text}</div>
      <div className="reply-actions">
        <button
          className="btn small primary"
          onClick={() => {
            setErr('')
            window.wren.im
              .insert(text)
              .then(() => flash('inserted'))
              .catch((e) => setErr(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')))
          }}
          title="放进右侧聊天的输入框，你自己按发送"
        >
          {state === 'inserted' ? <IconCheck size={14} /> : <IconInsert size={14} />} {state === 'inserted' ? '已放入输入框' : '插入到聊天框'}
        </button>
        <button
          className="btn small"
          onClick={() => void navigator.clipboard.writeText(text).then(() => flash('copied'))}
        >
          {state === 'copied' ? <IconCheck size={14} /> : <IconCopy size={14} />} {state === 'copied' ? '已复制' : '复制'}
        </button>
        {err && <span className="reply-err">{err}</span>}
      </div>
    </div>
  )
}

const mdComponents = {
  pre(props: React.HTMLAttributes<HTMLPreElement> & { node?: unknown }) {
    const child = (props.children as React.ReactElement<{ className?: string; children?: React.ReactNode }> | undefined)
    const cls = child?.props?.className ?? ''
    if (/\blanguage-reply\b/.test(cls)) return <ReplyCard text={String(child?.props?.children ?? '').replace(/\n$/, '')} />
    const { node: _n, ...rest } = props
    return <pre {...rest} />
  }
}

type ToolResult = Extract<Part, { type: 'tool_result' }>

export function MessageList(props: { messages: ChatMessage[]; draft: ChatMessage | null; activity?: string }): React.JSX.Element {
  const { messages, draft } = props
  const results = useMemo(() => {
    const m = new Map<string, ToolResult>()
    for (const msg of messages) for (const p of msg.parts) if (p.type === 'tool_result') m.set(p.toolCallId, p)
    return m
  }, [messages])
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Newer Chromium returns a promise from scrollIntoView; an effect must not return it.
    void end.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, draft])

  const visible = messages.filter((m) => m.parts.some((p) => p.type !== 'tool_result'))
  return (
    <div className="messages">
      {visible.map((m) => (
        <MessageItem key={m.id} message={m} results={results} />
      ))}
      {draft && <MessageItem message={draft} results={results} live />}
      {props.activity && <div className="activity">{props.activity}</div>}
      <div ref={end} />
    </div>
  )
}

function MessageItem(props: { message: ChatMessage; results: Map<string, ToolResult>; live?: boolean }): React.JSX.Element {
  const { message, results } = props
  const user = message.role === 'user'
  return (
    <div className={`msg ${user ? 'msg-user' : 'msg-assistant'}`}>
      <div className="msg-body">
        {message.parts.map((p, i) => (
          <PartView key={i} part={p} results={results} />
        ))}
        {props.live && message.parts.length === 0 && <span className="typing">思考中…</span>}
      </div>
    </div>
  )
}

function PartView({ part, results }: { part: Part; results: Map<string, ToolResult> }): React.JSX.Element | null {
  switch (part.type) {
    case 'text':
      return (
        <div className="md">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={mdComponents}>
            {part.text}
          </ReactMarkdown>
        </div>
      )
    case 'image':
      return <img className="msg-image" src={`data:${part.image.mediaType};base64,${part.image.data}`} />
    case 'attachment':
      return <AttachmentChip attachment={part.attachment} />
    case 'thinking':
      return (
        <details className="thinking">
          <summary>思考过程</summary>
          <div className="md">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{part.text}</ReactMarkdown>
          </div>
        </details>
      )
    case 'tool_call':
      return <ToolStep call={part} result={results.get(part.id)} />
    case 'notice':
      return <div className={`notice notice-${part.level}`}>{part.text}</div>
    case 'tool_result':
      return null
  }
}

function toolLabel(name: string, input: Record<string, unknown>, toolset?: string): string {
  const member = toolset === 'computer' ? name : name === 'computer' ? String(input.action) : null
  if (member) {
    const c = input.coordinate as number[] | undefined
    return `电脑 · ${member}${c ? ` (${c[0]}, ${c[1]})` : ''}${input.text ? ` “${String(input.text).slice(0, 30)}”` : ''}`
  }
  const arg = (input.url ?? input.ref ?? input.app ?? input.key ?? input.action ?? '') as string
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
  if (mcp) return `插件 ${mcp[1]} · ${mcp[2]}`
  if (name === 'im_insert_reply') return `IM · 放入输入框 “${String(input.text ?? '').slice(0, 30)}”`
  if (name === 'im_read_chat') return 'IM · 读取当前聊天'
  if (name === 'memory_write') {
    const t = String(input.text ?? '').slice(0, 40)
    return input.action === 'delete' ? `记忆 · 忘掉 ${String(input.id ?? '')}` : input.action === 'update' ? `记忆 · 改成 “${t}”` : `记忆 · 记下 “${t}”`
  }
  if (name === 'schedule_task') return input.action === 'list' ? '定时任务 · 查看' : `定时任务 · 新建 “${String(input.name ?? '').slice(0, 30)}”`
  return `${name.replace(/^browser_/, '浏览器 · ').replace(/^mac_/, 'Mac · ').replace(/^im_/, 'IM · ')}${arg ? ` ${String(arg).slice(0, 60)}` : ''}`
}

function ToolStep({ call, result }: { call: Extract<Part, { type: 'tool_call' }>; result?: ToolResult }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const input = (call.input ?? {}) as Record<string, unknown>
  const status = !result ? 'pending' : result.isError ? 'error' : 'ok'
  const img = result?.content.find((c): c is Extract<ToolResultContent, { type: 'image' }> => c.type === 'image')
  const textOut = result?.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n')
  return (
    <div className={`tool tool-${status}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-icon">{status === 'pending' ? '◌' : status === 'error' ? '!' : '✓'}</span>
        <span className="tool-label">{toolLabel(call.name, input, call.toolset)}</span>
      </button>
      {img && <img className="tool-thumb" src={`data:${img.image.mediaType};base64,${img.image.data}`} onClick={() => setOpen(!open)} />}
      {open && (
        <div className="tool-detail">
          <pre>{JSON.stringify(input, null, 2)}</pre>
          {textOut && <pre>{textOut.length > 4000 ? `${textOut.slice(0, 4000)}\n…` : textOut}</pre>}
        </div>
      )}
    </div>
  )
}

export function AttachmentChip(props: { attachment: Attachment; onRemove?: () => void }): React.JSX.Element {
  const a = props.attachment
  const icon = { element: '⌖', page: '▤', app: '▣', image: '▨', im: '💬', file: '📄' }[a.kind]
  const img = a.kind === 'element' ? a.image : a.kind === 'image' ? a.image : undefined
  const title =
    a.kind === 'element'
      ? `${a.pageTitle}\n${a.selector}`
      : a.kind === 'page'
        ? a.url
        : a.kind === 'app'
          ? a.bundleId
          : a.kind === 'im'
            ? `${a.app} · ${a.chatTitle}（${a.messages.length} 条消息）`
            : a.kind === 'file'
              ? `${a.name}（${Math.max(1, Math.round(a.size / 1024))} KB）`
              : a.label
  return (
    <span className="chip" title={title}>
      {img ? <img src={`data:${img.mediaType};base64,${img.data}`} /> : <span className="chip-icon">{icon}</span>}
      <span className="chip-label">{a.label}</span>
      {props.onRemove && (
        <button className="chip-x" onClick={props.onRemove} aria-label="移除">
          ×
        </button>
      )}
    </span>
  )
}
