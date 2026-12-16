import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Attachment, ChatMessage, Part, ToolResultContent } from '@shared/types'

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
    end.current?.scrollIntoView({ block: 'end' })
  }, [messages.length, draft])

  const visible = messages.filter((m) => m.parts.some((p) => p.type !== 'tool_result'))
  return (
    <div className="messages">
      {visible.length === 0 && !draft && (
        <div className="empty">
          <div className="empty-mark">W</div>
          <p>问点什么，或者在右侧浏览器里打开一个网页，选中元素附加到对话里。</p>
          <p className="muted">打开“电脑控制”后，Wren 可以看屏幕并操作你的 Mac。</p>
        </div>
      )}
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
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{part.text}</ReactMarkdown>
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
  return `${name.replace(/^browser_/, '浏览器 · ').replace(/^mac_/, 'Mac · ')}${arg ? ` ${String(arg).slice(0, 60)}` : ''}`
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
  const icon = a.kind === 'element' ? '⌖' : a.kind === 'page' ? '▤' : a.kind === 'app' ? '▣' : '▨'
  const img = a.kind === 'element' ? a.image : a.kind === 'image' ? a.image : undefined
  const title =
    a.kind === 'element' ? `${a.pageTitle}\n${a.selector}` : a.kind === 'page' ? a.url : a.kind === 'app' ? a.bundleId : a.label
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
