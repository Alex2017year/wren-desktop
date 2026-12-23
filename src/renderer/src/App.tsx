import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentEvent,
  AgentState,
  Attachment,
  ChatMessage,
  Conversation,
  ContextUsage,
  ConversationSummary,
  ConvMode,
  ImExtension,
  ImSnapshot,
  ImSuggestions,
  ImTabState,
  Part,
  PluginView,
  Settings,
  SettingsUpdate,
  SopEntry,
  SopSimilar
} from '@shared/types'
import { ContextPill, MessageList } from './components/MessageList'
import { Composer } from './components/Composer'
import { RightPanel, type AskPeek, type RightPanelHandle } from './components/RightPanel'
import { SettingsDialog } from './components/SettingsDialog'
import { SearchDialog, Sidebar } from './components/Sidebar'
import { PluginsPage } from './components/PluginsPage'
import { ImExtensionsPage } from './components/ImExtensionsPage'
import { MemoryPage } from './components/MemoryPage'
import { SchedulerPage } from './components/SchedulerPage'
import { IconPanelRight, IconX } from './components/icons'

const SUGGESTIONS: Array<{ text: string; needsIm?: boolean }> = [
  { text: '帮我看看右边这个聊天，该怎么回？', needsIm: true },
  { text: '把右边聊天里对方提的问题列出来，逐条给我回复建议', needsIm: true },
  { text: '打开 github.com，帮我看看今天的通知' },
  { text: '帮我写一封邮件，跟客户说项目要延期一周' }
]

/** A fingerprint of a chat, so an unchanged chat isn't attached again. */
const chatKey = (s: ImSnapshot): string => `${s.tabId}|${s.chatTitle}|${s.messages.length}|${s.messages.at(-1)?.text ?? ''}`

export function App(): React.JSX.Element {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [list, setList] = useState<ConversationSummary[]>([])
  const [conv, setConv] = useState<Conversation | null>(null)
  const [draft, setDraft] = useState<ChatMessage | null>(null)
  const [state, setState] = useState<AgentState>({ status: 'idle' })
  const [running, setRunning] = useState<Set<string>>(new Set())
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [panelOpen, setPanelOpen] = useState(true)
  const [panelExpanded, setPanelExpanded] = useState(false)
  const [sideCollapsed, setSideCollapsed] = useState(() => localStorage.getItem('wren.side') === 'collapsed')
  const [dialog, setDialog] = useState<'' | 'settings' | 'search' | 'plugins' | 'im' | 'memory' | 'scheduler'>('')
  const [pluginTarget, setPluginTarget] = useState<string | undefined>()
  const [plugins, setPlugins] = useState<PluginView[]>([])
  const [imExtensions, setImExtensions] = useState<ImExtension[]>([])
  const [imSnapshots, setImSnapshots] = useState<Record<string, ImSnapshot>>({})
  const [imStates, setImStates] = useState<Record<string, ImTabState>>({})
  const [suggestions, setSuggestions] = useState<Record<string, ImSuggestions>>({})
  const [activeImTab, setActiveImTab] = useState<string | null>(null)
  const [imContext, setImContext] = useState(true)
  const [error, setError] = useState('')
  const [panelWidth, setPanelWidth] = useState(() => Number(localStorage.getItem('wren.panelWidth')) || 520)
  const panel = useRef<RightPanelHandle>(null)
  const [similar, setSimilar] = useState<SopSimilar | null>(null)
  const dismissedSimilar = useRef<Set<string>>(new Set())
  const convId = useRef<string | null>(null)
  convId.current = conv?.id ?? null
  /** Per conversation: the chat fingerprint last attached. */
  const sentChats = useRef<Record<string, string>>({})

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

  const newChat = useCallback(
    async (mode: ConvMode = 'work') => {
      // Reuse an untouched new conversation instead of piling up empty ones.
      if (conv && conv.messages.length === 0) {
        if ((conv.mode ?? 'work') !== mode) {
          await window.wren.conversations.setMode(conv.id, mode)
          setConv({ ...conv, mode })
        }
        return
      }
      const c = await window.wren.conversations.create({ mode })
      setConv(c)
      setDraft(null)
      setAttachments([])
      setError('')
      await refreshList()
    },
    [conv, refreshList]
  )

  useEffect(() => {
    void (async () => {
      setSettings(await window.wren.settings.get())
      setPlugins(await window.wren.plugins.list())
      setImExtensions(await window.wren.im.extensions())
      const l = await window.wren.conversations.list()
      setList(l)
      const c = await window.wren.conversations.create({ mode: 'work' })
      setConv(c)
    })()
    const offs = [
      window.wren.plugins.onChanged(setPlugins),
      window.wren.im.onExtensions(setImExtensions),
      window.wren.im.onSnapshot((s) => setImSnapshots((m) => ({ ...m, [s.tabId]: s }))),
      window.wren.im.onStates((l) => setImStates(Object.fromEntries(l.map((s) => [s.tabId, s])))),
      window.wren.im.onSuggestions((s) => setSuggestions((m) => ({ ...m, [s.tabId]: s }))),
      window.wren.im.onFocusTab((id) => panel.current?.focusTab(id))
    ]
    return () => offs.forEach((f) => f())
  }, [])

  // 总结成 SOP: PPT updates and drafts made now belong to the open conversation.
  const activeId = conv?.id ?? null
  const convRunning = !!conv && running.has(conv.id)
  useEffect(() => {
    void window.wren.sop.setActive(activeId)
  }, [activeId])
  // When a task ends and it looks like one done before, offer to save a SOP. Never saves by itself.
  useEffect(() => {
    setSimilar(null)
    if (!activeId || convRunning || dismissedSimilar.current.has(activeId)) return
    let live = true
    void window.wren.sop.similar(activeId).then((s) => live && setSimilar(s))
    return () => {
      live = false
    }
  }, [activeId, convRunning])

  const applySop = useCallback((entry: SopEntry, text: string, prefill = true) => {
    const a: Attachment = { kind: 'file', id: `sop-${entry.id}-${Date.now()}`, label: `SOP：${entry.title}`, name: entry.name, mediaType: 'text/markdown', size: text.length, text }
    setAttachments((xs) => [...xs.filter((x) => !(x.kind === 'file' && x.name === entry.name)), a])
    if (prefill) window.dispatchEvent(new CustomEvent('wren:prefill', { detail: `按附上的 SOP「${entry.title}」来做这件事：` }))
  }, [])

  // Voice bar: a voice conversation changed (show it in the list) or the user asked to open it.
  useEffect(() => {
    const offs = [
      window.wren.voice.onConversation((id) => {
        void refreshList()
        if (convId.current === id) void open(id)
      }),
      window.wren.voice.onOpenConversation((id) => {
        void refreshList()
        void open(id)
      })
    ]
    return () => offs.forEach((f) => f())
  }, [open, refreshList])

  // 定时任务: runs make conversations in the background; a notification or the tray can ask to open one.
  useEffect(() => {
    const offs = [
      window.wren.scheduler.onChanged(() => void refreshList()),
      window.wren.scheduler.onOpen((t) => {
        void refreshList()
        if (t.conversationId) {
          setDialog('')
          void open(t.conversationId)
        } else setDialog('scheduler')
      })
    ]
    return () => offs.forEach((f) => f())
  }, [open, refreshList])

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
        if (e.messages) {
          const list = e.messages
          setConv((c) => (c && c.id === e.conversationId ? { ...c, messages: list } : c))
        }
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const mod = e.metaKey || e.ctrlKey
      if (!mod) return
      const k = e.key.toLowerCase()
      if (e.key === '\\') {
        e.preventDefault()
        setPanelOpen((o) => !o)
      } else if (k === 'n' && !e.shiftKey) {
        e.preventDefault()
        void newChat()
      } else if (k === 'k') {
        e.preventDefault()
        setDialog('search')
      } else if (k === 's' && e.shiftKey) {
        e.preventDefault()
        toggleSide()
      } else if (k === ',') {
        e.preventDefault()
        setDialog('settings')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [newChat])

  const toggleSide = (): void =>
    setSideCollapsed((c) => {
      localStorage.setItem('wren.side', c ? 'open' : 'collapsed')
      return !c
    })

  const imChat = activeImTab ? (imSnapshots[activeImTab] ?? imStates[activeImTab]?.snapshot ?? null) : null
  const imOff = !!conv?.disabledPlugins?.includes('builtin:im')

  /** Builds the IM attachment for this message, if the chat changed since it was last sent here. */
  const imAttachment = async (force = false): Promise<Attachment | null> => {
    if (!conv || !activeImTab || imOff) return null
    const snap = await window.wren.im.snapshot(activeImTab).catch(() => null)
    if (!snap || !snap.messages.length) return null
    const key = chatKey(snap)
    if (!force && sentChats.current[conv.id] === key) return null
    sentChats.current[conv.id] = key
    return {
      kind: 'im',
      id: `im-${Date.now()}`,
      label: `${snap.app} · ${snap.chatTitle || '聊天'}`,
      app: snap.app,
      chatTitle: snap.chatTitle,
      url: snap.url,
      messages: snap.messages.slice(-60),
      capturedAt: snap.capturedAt
    }
  }

  const send = async (parts: Part[]): Promise<void> => {
    if (!conv) return
    setError('')
    const hasIm = parts.some((p) => p.type === 'attachment' && p.attachment.kind === 'im')
    const im = imContext && !hasIm ? await imAttachment() : null
    const all: Part[] = im ? [{ type: 'attachment', attachment: im }, ...parts] : parts
    setRunning((r) => new Set(r).add(conv.id))
    // Show the user's message at once; the committed copy replaces it.
    setConv((c) => (c ? { ...c, messages: [...c.messages, { id: `pending-${Date.now()}`, role: 'user', parts: all, createdAt: Date.now() } as ChatMessage] } : c))
    await window.wren.agent.send(conv.id, all)
    void refreshList()
  }

  /** "问 Wren" in the IM panel: attach the chat and suggest a question. */
  const useChat = async (tabId: string): Promise<void> => {
    setActiveImTab(tabId)
    const snap = await window.wren.im.snapshot(tabId).catch(() => null)
    if (!snap || !conv) return
    sentChats.current[conv.id] = chatKey(snap)
    setAttachments((a) => [
      ...a.filter((x) => x.kind !== 'im'),
      {
        kind: 'im',
        id: `im-${Date.now()}`,
        label: `${snap.app} · ${snap.chatTitle || '聊天'}`,
        app: snap.app,
        chatTitle: snap.chatTitle,
        url: snap.url,
        messages: snap.messages.slice(-60),
        capturedAt: snap.capturedAt
      }
    ])
    window.dispatchEvent(new CustomEvent('wren:prefill', { detail: '这条该怎么回？' }))
  }

  const toggleComputer = async (): Promise<void> => {
    if (!conv) return
    const on = !conv.computerUse
    await window.wren.conversations.setComputerUse(conv.id, on)
    setConv({ ...conv, computerUse: on })
  }

  const togglePlugin = async (id: string): Promise<void> => {
    if (!conv) return
    const cur = conv.disabledPlugins ?? []
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
    await window.wren.conversations.setDisabledPlugins(conv.id, next)
    setConv({ ...conv, disabledPlugins: next })
  }

  const setMode = async (mode: ConvMode): Promise<void> => {
    if (!conv) return
    await window.wren.conversations.setMode(conv.id, mode)
    setConv({ ...conv, mode })
  }

  const saveSettings = async (u: SettingsUpdate): Promise<void> => setSettings(await window.wren.settings.update(u))

  /** 压缩上下文: through one message ("压缩到这里"), or everything but the newest messages. */
  const compact = async (uptoMessageId?: string): Promise<void> => {
    if (!conv || running.has(conv.id)) return
    const id = conv.id
    setError('')
    setRunning((r) => new Set(r).add(id))
    try {
      const c = await window.wren.conversations.compact(id, uptoMessageId)
      if (convId.current === id) setConv(c)
    } catch (e) {
      setError(String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  // How full the context is, refreshed whenever the message count changes and the run is idle.
  const [usage, setUsage] = useState<ContextUsage | null>(null)
  const msgCount = conv?.messages.length ?? 0
  const convIsRunning = !!conv && running.has(conv.id)
  useEffect(() => {
    if (!activeId || convIsRunning) return
    let live = true
    void window.wren.conversations.contextUsage(activeId).then((u) => live && setUsage(u))
    return () => {
      live = false
    }
  }, [activeId, msgCount, convIsRunning, settings])

  const isRunning = !!conv && running.has(conv.id)
  const activity = isRunning && state.status !== 'idle' ? state.activity : undefined
  const empty = !!conv && conv.messages.length === 0 && !draft
  const mode = conv?.mode ?? 'work'

  const composer = (big: boolean): React.JSX.Element => (
    <Composer
      big={big}
      focusKey={conv?.id}
      running={isRunning}
      attachments={attachments}
      setAttachments={setAttachments}
      computerUse={!!conv?.computerUse}
      onToggleComputerUse={() => void toggleComputer()}
      settings={settings}
      onSaveSettings={saveSettings}
      plugins={plugins}
      disabledPlugins={conv?.disabledPlugins ?? []}
      onTogglePlugin={(id) => void togglePlugin(id)}
      onManagePlugins={() => {
        setPluginTarget(undefined)
        setDialog('plugins')
      }}
      imChat={imChat}
      onUseSop={(e, t) => applySop(e, t, false)}
      imContext={imContext}
      onToggleImContext={() => setImContext((x) => !x)}
      placeholder={empty ? (mode === 'chat' ? '问 Wren 任何问题' : '使用 Wren 工作') : '给 Wren 发消息'}
      onSend={(p) => void send(p)}
      onStop={() => conv && void window.wren.agent.stop(conv.id)}
    />
  )

  // The floating box in the full-screen panel: its message goes to the open conversation with
  // whatever is waiting in the composer (a page, a picked element…); the newest reply shows above it.
  const lastReply = draft ?? [...(conv?.messages ?? [])].reverse().find((m) => m.role === 'assistant')
  const peek: AskPeek = {
    running: isRunning,
    reply: lastReply
      ? lastReply.parts
          .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
          .map((p) => p.text)
          .join('\n')
          .trim()
      : '',
    pending: attachments.map((a) => a.label)
  }
  const askFromPanel = (text: string): void => {
    const parts: Part[] = [...attachments.map((a): Part => ({ type: 'attachment', attachment: a })), { type: 'text', text }]
    setAttachments([])
    void send(parts)
  }

  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startW = panelWidth
    document.body.classList.add('resizing')
    const move = (ev: MouseEvent): void => setPanelWidth(Math.min(Math.max(340, startW + startX - ev.clientX), window.innerWidth - 420))
    const up = (): void => {
      document.body.classList.remove('resizing')
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      setPanelWidth((w) => {
        localStorage.setItem('wren.panelWidth', String(w))
        return w
      })
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return (
    <div className={`app platform-${window.wren.platform} ${panelExpanded && panelOpen ? 'panel-expanded' : ''}`}>
      <Sidebar
        collapsed={sideCollapsed}
        onToggle={toggleSide}
        list={list}
        currentId={conv?.id}
        running={running}
        plugins={plugins}
        imExtensions={imExtensions}
        onNew={() => void newChat()}
        onOpen={(id) => void open(id)}
        onDelete={(c) => {
          if (!confirm(`删除“${c.title}”？`)) return
          void window.wren.conversations.remove(c.id).then(async () => {
            await refreshList()
            if (c.id === conv?.id) setConv(await window.wren.conversations.create({ mode: 'work' }))
          })
        }}
        onSearch={() => setDialog('search')}
        onPlugins={(id) => {
          setPluginTarget(id)
          setDialog('plugins')
        }}
        onImExtensions={() => setDialog('im')}
        onOpenIm={(e) => panel.current?.openIm(e)}
        onSettings={() => setDialog('settings')}
        onMemory={() => setDialog('memory')}
        onScheduler={() => setDialog('scheduler')}
      />

      <main className="chat">
        <header className="chat-head drag">
          <span className="chat-title">{empty ? '' : (conv?.title ?? '')}</span>
          <span className="spacer" />
          {similar && conv && !empty && !isRunning && (
            <span className="sop-similar">
              <span>和「{similar.title}」像是同一类事</span>
              <button
                className="g-link"
                onClick={() => {
                  dismissedSimilar.current.add(conv.id)
                  setSimilar(null)
                  panel.current?.openSop(true)
                }}
              >
                存成 SOP？
              </button>
              <button
                className="g-link"
                title="不用"
                onClick={() => {
                  dismissedSimilar.current.add(conv.id)
                  setSimilar(null)
                }}
              >
                <IconX size={11} />
              </button>
            </span>
          )}
          {conv && !empty && !isRunning && (
            <button className="btn small sop-btn" title="把这段对话做的事总结成下次能照着做的 SOP" onClick={() => panel.current?.openSop(true)}>
              总结成 SOP
            </button>
          )}
          {!panelOpen && (
            <button className="icon" onClick={() => setPanelOpen(true)} title="打开右侧面板（⌘\）">
              <IconPanelRight size={17} />
            </button>
          )}
        </header>

        {empty ? (
          <div className="home">
            <div className="seg mode-seg">
              <button className={mode === 'chat' ? 'on' : ''} onClick={() => void setMode('chat')} title="只聊天，不用任何工具">
                聊天
              </button>
              <button className={mode === 'work' ? 'on' : ''} onClick={() => void setMode('work')} title="可以用浏览器、IM、插件和电脑控制">
                工作
              </button>
            </div>
            <h1 className="home-title">我们要做什么？</h1>
            {composer(true)}
            <div className="home-chips">
              <button className="chip-btn" onClick={() => setDialog('im')}>
                聊天应用
              </button>
              <button
                className="chip-btn"
                onClick={() =>
                  void window.wren.files.pick().then((f) => f.length && setAttachments((a) => [...a, ...f])).catch(() => {})
                }
              >
                文件
              </button>
              <button
                className="chip-btn"
                onClick={() => {
                  setPluginTarget(undefined)
                  setDialog('plugins')
                }}
              >
                插件
              </button>
            </div>
            <div className="home-suggestions">
              {SUGGESTIONS.filter((s) => !s.needsIm || imChat).map((s) => (
                <button key={s.text} className="home-suggestion" onClick={() => window.dispatchEvent(new CustomEvent('wren:prefill', { detail: s.text }))}>
                  {s.text}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {conv ? (
              <MessageList messages={conv.messages} draft={draft} activity={activity} onCompact={isRunning ? undefined : (id) => void compact(id)} />
            ) : (
              <div className="messages" />
            )}
            {error && <div className="error-bar">{error}</div>}
            {usage && conv && conv.messages.length > 0 && (
              <ContextPill usage={usage} threshold={settings?.compaction?.threshold ?? 80} busy={isRunning} onCompact={() => void compact()} />
            )}
            {composer(false)}
          </>
        )}
      </main>

      {/* Kept mounted while hidden so pages, chats and the agent's refs survive toggling. */}
      <div className={`panel-wrap ${panelOpen ? '' : 'hidden'}`} style={panelExpanded ? undefined : { width: panelWidth }}>
        {!panelExpanded && <div className="resize-handle" onMouseDown={startResize} />}
        <RightPanel
          ref={panel}
          expanded={panelExpanded}
          onClose={() => {
            setPanelOpen(false)
            setPanelExpanded(false)
          }}
          onToggleExpand={() => setPanelExpanded((x) => !x)}
          onRequestOpen={() => setPanelOpen(true)}
          imExtensions={imExtensions}
          imSnapshots={imSnapshots}
          imStates={imStates}
          suggestions={suggestions}
          onAttach={(a) => setAttachments((x) => [...x, a])}
          onUseChat={(id) => {
            setPanelExpanded(false)
            void useChat(id)
          }}
          onManageIm={() => setDialog('im')}
          conv={conv && !empty ? { id: conv.id, title: conv.title } : null}
          onUseSop={applySop}
          onAsk={askFromPanel}
          onStop={() => conv && void window.wren.agent.stop(conv.id)}
          peek={peek}
          onActiveImTab={(id) => {
            if (id) setActiveImTab(id)
            else setActiveImTab(null)
          }}
        />
      </div>

      {dialog === 'settings' && settings && <SettingsDialog settings={settings} onSave={saveSettings} onClose={() => setDialog('')} />}
      {dialog === 'memory' && settings && (
        <MemoryPage
          settings={settings.memory}
          onSettings={(m) => saveSettings({ memory: m })}
          onClose={() => setDialog('')}
          onOpenConversation={(id) => {
            setDialog('')
            void open(id)
          }}
        />
      )}
      {dialog === 'scheduler' && settings && (
        <SchedulerPage
          background={settings.background}
          onBackground={(b) => saveSettings({ background: b })}
          onClose={() => setDialog('')}
          onOpenConversation={(id) => {
            setDialog('')
            void refreshList()
            void open(id)
          }}
        />
      )}
      {dialog === 'search' && <SearchDialog list={list} onOpen={(id) => void open(id)} onClose={() => setDialog('')} />}
      {dialog === 'plugins' && <PluginsPage plugins={plugins} initial={pluginTarget} onClose={() => setDialog('')} />}
      {dialog === 'im' && (
        <ImExtensionsPage
          extensions={imExtensions}
          onOpen={(e) => {
            setDialog('')
            panel.current?.openIm(e)
          }}
          onClose={() => setDialog('')}
        />
      )}
    </div>
  )
}
