import { useRef, useState } from 'react'
import type { Attachment, Part } from '@shared/types'
import { AttachmentChip } from './MessageList'
import { fileToImage, uid } from '../util'

export function Composer(props: {
  running: boolean
  attachments: Attachment[]
  setAttachments: (a: Attachment[]) => void
  computerUse: boolean
  onToggleComputerUse: () => void
  modelLabel: string
  onSend: (parts: Part[]) => void
  onStop: () => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const composing = useRef(false)
  const { attachments, setAttachments } = props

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

  const onPaste = async (e: React.ClipboardEvent): Promise<void> => {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    if (!files.length) return
    e.preventDefault()
    const added: Attachment[] = []
    for (const f of files) {
      const image = await fileToImage(f)
      added.push({ kind: 'image', id: uid(), label: f.name || '图片', image })
    }
    setAttachments([...attachments, ...added])
  }

  return (
    <div className="composer">
      {attachments.length > 0 && (
        <div className="composer-chips">
          {attachments.map((a) => (
            <AttachmentChip key={a.id} attachment={a} onRemove={() => setAttachments(attachments.filter((x) => x.id !== a.id))} />
          ))}
        </div>
      )}
      <textarea
        value={text}
        placeholder="给 Wren 发消息（Enter 发送，Shift+Enter 换行）"
        rows={Math.min(8, Math.max(2, text.split('\n').length))}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => void onPaste(e)}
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
        <button
          className={`toggle ${props.computerUse ? 'on' : ''}`}
          onClick={props.onToggleComputerUse}
          title="允许 Wren 看屏幕、用鼠标和键盘操作你的 Mac（每次开始前会先问你）"
        >
          <span className="toggle-dot" />
          电脑控制
        </button>
        <span className="model-label">{props.modelLabel}</span>
        <span className="spacer" />
        {props.running ? (
          <button className="btn stop" onClick={props.onStop}>
            停止
          </button>
        ) : (
          <button className="btn primary" onClick={send} disabled={!text.trim() && attachments.length === 0}>
            发送
          </button>
        )}
      </div>
    </div>
  )
}
