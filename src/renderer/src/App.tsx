import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentEvent, AgentState, Attachment, ChatMessage, Conversation, ConversationSummary, Part, Settings, SettingsUpdate } from '@shared/types'
import { MessageList } from './components/MessageList'
import { Composer } from './components/Composer'
import { BrowserPane } from './components/BrowserPane'
import { SettingsDialog } from './components/SettingsDialog'

export function App(): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [list, setList] = useState<ConversationSummary[]>([])
  const [conv, setConv] = useState<Conversation | null>(null)
  const [draft, setDraft] = useState<ChatMessage | null>(null)
  const [state, setState] = useState<AgentState>({ status: 'idle' })
  const [running, setRunning] = useState<Set<string>>(new Set())
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [browserOpen, setBrowserOpen] = useState(true)
  const [showSettings, setShowSettings] = useState(false)
  const [error, setError] = useState('')
  const convId = useRef<string | null>(null)
  convId.current = conv?.id ?? null

  const refreshList = useCallback(async () => setList(await window.wren.conversations.list()), [])

  const open = useCallback(async (id: string) => {
    const c = await window.wren.conversations.get(id)
    if (c) {
      setConv(c)
      setDraft(null)
      setAttachments([])
      setError('')
    }
  }, [])

  const newChat = useCallback(async () => {
    const c = await window.wren.conversations.create()
    setConv(c)
    setDraft(null)
    setAttachments([])
    await refreshList()
  }, [refreshList])

  useEffect(() => {
    void (async () => {
      setSettings(await window.wren.settings.get())
      const l = await window.wren.conversations.list()
      setList(l)
      if (l[0]) await open(l[0].id)
      else await newChat()
    })()
  }, [])

  useEffect(
    () =>
      window.wren.agent.onEvent((e: AgentEvent) => {
        if (e.done)
          setRunning((r) => {
            const n = new Set(r)
            n.delete(e.conversationId)
            return n
          })
        if (e.conversationId !== convId.current) {
          if (e.done) void refreshList()
          return
        }
        if (e.message) setDraft(e.message)
        if (e.committed) {
          const m = e.committed
          setConv((c) => (c && c.id === e.conversationId && !c.messages.some((x) => x.id === m.id) ? { ...c, messages: [...c.messages, m] } : c))
          setDraft((d) => (d && d.id === m.id ? null : d))
        }
        if (e.state) setState(e.state)
        if (e.error) setError(e.error)
        if (e.done) {
          setDraft(null)
          void refreshList()
          void open(e.conversationId)
        }
      }),
    [open, refreshList]
  )

  useEffect(() => window.wren.browser.onOpenRequest(() => setBrowserOpen(true)), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault()
        setBrowserOpen((o) => !o)
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n' && !e.shiftKey) {
        e.preventDefault()
        void newChat()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [newChat])

  const send = async (parts: Part[]): Promise<void> => {
    if (!conv) return
    setError('')
    setRunning((r) => new Set(r).add(conv.id))
    await window.wren.agent.send(conv.id, parts)
  }

  const toggleComputer = async (): Promise<void> => {
    if (!conv) return
    const on = !conv.computerUse
    await window.wren.conversations.setComputerUse(conv.id, on)
    setConv({ ...conv, computerUse: on })
  }

  const saveSettings = async (u: SettingsUpdate): Promise<void> => setSettings(await window.wren.settings.update(u))

  const isRunning = !!conv && running.has(conv.id)
  const modelLabel = settings ? settings[settings.provider].model : ''
  const activity = isRunning && state.status !== 'idle' ? state.activity : undefined

  return (
    <div className="app">
      <nav className="sidebar">
        <div className="sidebar-top">
          <span className="brand">Wren</span>
          <button className="icon" onClick={() => void newChat()} title="新对话（⌘N）">
            ＋
          </button>
        </div>
        <div className="conv-list">
          {list.map((c) => (
            <div key={c.id} className={`conv ${c.id === conv?.id ? 'active' : ''}`} onClick={() => void open(c.id)}>
              <span className="conv-title">{c.title}</span>
              {running.has(c.id) && <span className="conv-dot" />}
              <button
                className="conv-del"
                title="删除"
                onClick={(e) => {
                  e.stopPropagation()
                  if (!confirm(`删除“${c.title}”？`)) return
                  void window.wren.conversations.remove(c.id).then(async () => {
                    await refreshList()
                    if (c.id === conv?.id) setConv(null)
                  })
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <button className="sidebar-settings" onClick={() => setShowSettings(true)}>
          ⚙ 设置
        </button>
      </nav>

      <main className="chat">
        <header className="chat-head">
          <span className="chat-title">{conv?.title ?? ''}</span>
          <span className="spacer" />
          {!browserOpen && (
            <button className="btn small" onClick={() => setBrowserOpen(true)} title="⌘\">
              打开浏览器
            </button>
          )}
        </header>
        {conv ? (
          <MessageList messages={conv.messages} draft={draft} activity={activity} />
        ) : (
          <div className="messages" />
        )}
        {error && <div className="error-bar">{error}</div>}
        <Composer
          running={isRunning}
          attachments={attachments}
          setAttachments={setAttachments}
          computerUse={!!conv?.computerUse}
          onToggleComputerUse={() => void toggleComputer()}
          modelLabel={modelLabel}
          onSend={(p) => void send(p)}
          onStop={() => conv && void window.wren.agent.stop(conv.id)}
        />
      </main>

      {/* Kept mounted while hidden so the page and the agent's refs survive toggling. */}
      <div className={`browser-wrap ${browserOpen ? '' : 'hidden'}`}>
        <BrowserPane onAttach={(a) => setAttachments((x) => [...x, a])} onClose={() => setBrowserOpen(false)} />
      </div>

      {showSettings && settings && <SettingsDialog settings={settings} onSave={saveSettings} onClose={() => setShowSettings(false)} />}
    </div>
  )
}
