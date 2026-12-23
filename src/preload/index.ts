import { contextBridge, ipcRenderer } from 'electron'
import type {
  DeckAnalysis,
  DeckEdit,
  DeckRequest,
  DeckWriteResult,
  GroundedDraft,
  GroundedInsertOptions,
  GroundedMetricsSummary,
  GroundedRequest,
  KnowledgeFolder,
  TargetCheck,
  AgentEvent,
  Attachment,
  BrowserCommand,
  BrowserHistoryEntry,
  BrowserTabInfo,
  CatalogEntry,
  Conversation,
  ContextUsage,
  ConversationSummary,
  ConvMode,
  HudState,
  CompanionMark,
  VoiceSettings,
  VoiceState,
  ImExtension,
  ImExtensionInput,
  ImportCandidate,
  ImSnapshot,
  ImSuggestions,
  ImTabState,
  MemoryKind,
  MemoryView,
  Part,
  PermissionStatus,
  PluginInput,
  PluginView,
  Settings,
  SettingsUpdate,
  SchedulerView,
  TaskInput,
  ToolPolicy,
  SopDraft,
  SopDraftEdit,
  SopEntry,
  SopLibraryInfo,
  SopMatch,
  SopSimilar
} from '@shared/types'

const on = <T>(channel: string, cb: (v: T) => void): (() => void) => {
  const h = (_e: unknown, v: T): void => cb(v)
  ipcRenderer.on(channel, h)
  return () => ipcRenderer.removeListener(channel, h)
}

const api = {
  platform: process.platform,
  settings: {
    get: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
    update: (u: SettingsUpdate): Promise<Settings> => ipcRenderer.invoke('settings:update', u)
  },
  conversations: {
    list: (): Promise<ConversationSummary[]> => ipcRenderer.invoke('conv:list'),
    get: (id: string): Promise<Conversation | undefined> => ipcRenderer.invoke('conv:get', id),
    create: (init?: { mode?: ConvMode; computerUse?: boolean; disabledPlugins?: string[] }): Promise<Conversation> =>
      ipcRenderer.invoke('conv:new', init),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('conv:delete', id),
    setComputerUse: (id: string, on: boolean): Promise<void> => ipcRenderer.invoke('conv:setComputerUse', id, on),
    setMode: (id: string, mode: ConvMode): Promise<void> => ipcRenderer.invoke('conv:setMode', id, mode),
    setDisabledPlugins: (id: string, ids: string[]): Promise<void> => ipcRenderer.invoke('conv:setDisabledPlugins', id, ids),
    /** Summarize earlier messages: through `uptoMessageId`, or all but the newest ones. Resolves to the updated conversation. */
    compact: (id: string, uptoMessageId?: string): Promise<Conversation> => ipcRenderer.invoke('conv:compact', id, uptoMessageId),
    contextUsage: (id: string): Promise<ContextUsage | null> => ipcRenderer.invoke('conv:contextUsage', id)
  },
  agent: {
    send: (id: string, parts: Part[]): Promise<void> => ipcRenderer.invoke('agent:send', id, parts),
    stop: (id: string): Promise<void> => ipcRenderer.invoke('agent:stop', id),
    onEvent: (cb: (e: AgentEvent) => void) => on<AgentEvent>('agent:event', cb)
  },
  browser: {
    attach: (tabId: string, webContentsId: number, kind: 'web' | 'im', extensionId?: string): Promise<void> =>
      ipcRenderer.invoke('browser:attach', tabId, webContentsId, kind, extensionId),
    detach: (tabId: string): Promise<void> => ipcRenderer.invoke('browser:detach', tabId),
    activate: (tabId: string): Promise<void> => ipcRenderer.invoke('browser:activate', tabId),
    reportTabs: (tabs: BrowserTabInfo[]): Promise<void> => ipcRenderer.invoke('browser:tabs', tabs),
    onCommand: (cb: (c: BrowserCommand) => void) => on<BrowserCommand>('browser:command', cb),
    commandResult: (reqId: string, ok: boolean, value: unknown): void => ipcRenderer.send('browser:commandResult', reqId, ok, value),
    history: (q?: string): Promise<BrowserHistoryEntry[]> => ipcRenderer.invoke('browser:history', q),
    clearHistory: (): Promise<void> => ipcRenderer.invoke('browser:clearHistory'),
    pick: (): Promise<Attachment | null> => ipcRenderer.invoke('browser:pick'),
    cancelPick: (): Promise<void> => ipcRenderer.invoke('browser:cancelPick'),
    pageAttachment: (): Promise<Attachment> => ipcRenderer.invoke('browser:pageAttachment'),
    openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('browser:openExternal', url)
  },
  files: {
    pick: (): Promise<Attachment[]> => ipcRenderer.invoke('files:pick')
  },
  plugins: {
    list: (): Promise<PluginView[]> => ipcRenderer.invoke('plugins:list'),
    catalog: (): Promise<CatalogEntry[]> => ipcRenderer.invoke('plugins:catalog'),
    add: (input: PluginInput): Promise<PluginView> => ipcRenderer.invoke('plugins:add', input),
    addFromCatalog: (id: string, values: Record<string, string>): Promise<PluginView> =>
      ipcRenderer.invoke('plugins:addFromCatalog', id, values),
    update: (id: string, input: PluginInput): Promise<void> => ipcRenderer.invoke('plugins:update', id, input),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('plugins:remove', id),
    setEnabled: (id: string, on: boolean): Promise<void> => ipcRenderer.invoke('plugins:setEnabled', id, on),
    setToolPolicy: (id: string, tool: string, policy: ToolPolicy): Promise<void> =>
      ipcRenderer.invoke('plugins:setToolPolicy', id, tool, policy),
    reconnect: (id: string): Promise<void> => ipcRenderer.invoke('plugins:reconnect', id),
    importCandidates: (json?: string): Promise<ImportCandidate[]> => ipcRenderer.invoke('plugins:importCandidates', json),
    onChanged: (cb: (list: PluginView[]) => void) => on<PluginView[]>('plugins:changed', cb)
  },
  memory: {
    get: (): Promise<MemoryView> => ipcRenderer.invoke('memory:get'),
    setRules: (text: string): Promise<MemoryView> => ipcRenderer.invoke('memory:setRules', text),
    add: (text: string, kind?: MemoryKind): Promise<MemoryView> => ipcRenderer.invoke('memory:add', text, kind),
    update: (id: string, text: string, kind?: MemoryKind): Promise<MemoryView> => ipcRenderer.invoke('memory:update', id, text, kind),
    remove: (id: string): Promise<MemoryView> => ipcRenderer.invoke('memory:remove', id),
    clear: (): Promise<MemoryView> => ipcRenderer.invoke('memory:clear'),
    open: (): Promise<boolean> => ipcRenderer.invoke('memory:open'),
    onChanged: (cb: (v: MemoryView) => void) => on<MemoryView>('memory:changed', cb)
  },
  scheduler: {
    get: (): Promise<SchedulerView> => ipcRenderer.invoke('scheduler:get'),
    create: (input: TaskInput): Promise<SchedulerView> => ipcRenderer.invoke('scheduler:create', input),
    update: (id: string, patch: Partial<TaskInput>): Promise<SchedulerView> => ipcRenderer.invoke('scheduler:update', id, patch),
    setEnabled: (id: string, on: boolean): Promise<SchedulerView> => ipcRenderer.invoke('scheduler:setEnabled', id, on),
    remove: (id: string): Promise<SchedulerView> => ipcRenderer.invoke('scheduler:remove', id),
    runNow: (id: string): Promise<SchedulerView> => ipcRenderer.invoke('scheduler:runNow', id),
    stop: (id: string): Promise<SchedulerView> => ipcRenderer.invoke('scheduler:stop', id),
    onChanged: (cb: (v: SchedulerView) => void) => on<SchedulerView>('scheduler:changed', cb),
    /** A notification or the tray asks the window to open a run's conversation or the 定时任务 page. */
    onOpen: (cb: (t: { conversationId?: string; page?: 'scheduler' }) => void) => on<{ conversationId?: string; page?: 'scheduler' }>('scheduler:open', cb)
  },
  im: {
    extensions: (): Promise<ImExtension[]> => ipcRenderer.invoke('im:extensions'),
    addExtension: (input: ImExtensionInput): Promise<ImExtension> => ipcRenderer.invoke('im:addExtension', input),
    updateExtension: (id: string, input: ImExtensionInput): Promise<void> => ipcRenderer.invoke('im:updateExtension', id, input),
    removeExtension: (id: string): Promise<void> => ipcRenderer.invoke('im:removeExtension', id),
    setExtensionEnabled: (id: string, on: boolean): Promise<void> => ipcRenderer.invoke('im:setExtensionEnabled', id, on),
    states: (): Promise<ImTabState[]> => ipcRenderer.invoke('im:states'),
    snapshot: (tabId?: string): Promise<ImSnapshot | null> => ipcRenderer.invoke('im:snapshot', tabId),
    insert: (text: string, opts?: { tabId?: string; replace?: boolean }): Promise<{ tabId: string; chatTitle: string }> =>
      ipcRenderer.invoke('im:insert', text, opts),
    setAutoSuggest: (tabId: string, on: boolean): Promise<void> => ipcRenderer.invoke('im:setAutoSuggest', tabId, on),
    suggest: (tabId?: string): Promise<boolean> => ipcRenderer.invoke('im:suggest', tabId),
    onSnapshot: (cb: (s: ImSnapshot) => void) => on<ImSnapshot>('im:snapshot', cb),
    onSuggestions: (cb: (s: ImSuggestions) => void) => on<ImSuggestions>('im:suggestions', cb),
    onExtensions: (cb: (l: ImExtension[]) => void) => on<ImExtension[]>('im:extensions', cb),
    onStates: (cb: (l: ImTabState[]) => void) => on<ImTabState[]>('im:states', cb),
    onFocusTab: (cb: (tabId: string) => void) => on<string>('im:focusTab', cb)
  },
  knowledge: {
    list: (): Promise<KnowledgeFolder[]> => ipcRenderer.invoke('knowledge:list'),
    /** Opens a folder picker; null when the user cancels. */
    add: (): Promise<KnowledgeFolder | null> => ipcRenderer.invoke('knowledge:add'),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('knowledge:remove', id),
    setEnabled: (id: string, on: boolean): Promise<void> => ipcRenderer.invoke('knowledge:setEnabled', id, on),
    refresh: (id: string): Promise<KnowledgeFolder | undefined> => ipcRenderer.invoke('knowledge:refresh', id),
    onChanged: (cb: (l: KnowledgeFolder[]) => void) => on<KnowledgeFolder[]>('knowledge:changed', cb)
  },
  grounded: {
    generate: (req: GroundedRequest): Promise<GroundedDraft> => ipcRenderer.invoke('grounded:generate', req),
    cancel: (tabId?: string): Promise<void> => ipcRenderer.invoke('grounded:cancel', tabId),
    recheck: (id: string, text: string): Promise<GroundedDraft['gate']> => ipcRenderer.invoke('grounded:recheck', id, text),
    check: (id: string): Promise<TargetCheck> => ipcRenderer.invoke('grounded:check', id),
    insert: (id: string, text: string, opts?: GroundedInsertOptions): Promise<{ ok: boolean; check: TargetCheck }> =>
      ipcRenderer.invoke('grounded:insert', id, text, opts),
    metrics: (): Promise<GroundedMetricsSummary> => ipcRenderer.invoke('grounded:metrics'),
    openSource: (id: string, sourceId: string): Promise<boolean> => ipcRenderer.invoke('grounded:openSource', id, sourceId)
  },
  deck: {
    /** File pickers; Wren only reads files picked here. */
    pickPptx: (): Promise<string | null> => ipcRenderer.invoke('deck:pickPptx'),
    pickData: (): Promise<string[]> => ipcRenderer.invoke('deck:pickData'),
    analyze: (req: DeckRequest): Promise<DeckAnalysis> => ipcRenderer.invoke('deck:analyze', req),
    cancel: (): Promise<void> => ipcRenderer.invoke('deck:cancel'),
    edit: (id: string, edit: DeckEdit): Promise<DeckAnalysis> => ipcRenderer.invoke('deck:edit', id, edit),
    /** Saves a new file next to the original (or where the user picks); never over it. Null if cancelled. */
    write: (id: string, saveAs?: boolean): Promise<DeckWriteResult | null> => ipcRenderer.invoke('deck:write', id, saveAs),
    open: (path: string, reveal?: boolean): Promise<boolean> => ipcRenderer.invoke('deck:open', path, reveal)
  },
  sop: {
    /** Tells the main process which conversation is open, so PPT updates and drafts count as its work. */
    setActive: (id: string | null): Promise<void> => ipcRenderer.invoke('sop:setActive', id),
    summarize: (convId: string, hint?: string): Promise<SopDraft> => ipcRenderer.invoke('sop:summarize', convId, hint),
    cancel: (): Promise<void> => ipcRenderer.invoke('sop:cancel'),
    recheck: (id: string, edit: SopDraftEdit): Promise<SopDraft> => ipcRenderer.invoke('sop:recheck', id, edit),
    /** Saves only when every item passes; replaceId overwrites that SOP's file. */
    save: (id: string, edit: SopDraftEdit, replaceId?: string): Promise<SopEntry> => ipcRenderer.invoke('sop:save', id, edit, replaceId),
    library: (): Promise<SopLibraryInfo> => ipcRenderer.invoke('sop:library'),
    read: (id: string): Promise<string | null> => ipcRenderer.invoke('sop:read', id),
    remove: (id: string): Promise<SopLibraryInfo> => ipcRenderer.invoke('sop:remove', id),
    match: (text: string): Promise<SopMatch[]> => ipcRenderer.invoke('sop:match', text),
    similar: (convId: string): Promise<SopSimilar | null> => ipcRenderer.invoke('sop:similar', convId),
    /** Opens a SOP file, or the folder when no id is given. */
    open: (id?: string): Promise<boolean> => ipcRenderer.invoke('sop:open', id),
    pickDir: (): Promise<SopLibraryInfo> => ipcRenderer.invoke('sop:pickDir'),
    addToKnowledge: (): Promise<SopLibraryInfo> => ipcRenderer.invoke('sop:addToKnowledge')
  },
  permissions: {
    check: (): Promise<PermissionStatus> => ipcRenderer.invoke('permissions:check'),
    request: (kind: 'accessibility' | 'screenRecording'): Promise<PermissionStatus> =>
      ipcRenderer.invoke('permissions:request', kind)
  },
  hud: {
    onState: (cb: (s: HudState) => void) => on<HudState>('hud:state', cb),
    stop: (): void => ipcRenderer.send('hud:stop')
  },
  voice: {
    state: (): Promise<VoiceState> => ipcRenderer.invoke('voice:state'),
    open: (): Promise<void> => ipcRenderer.invoke('voice:open'),
    close: (): Promise<void> => ipcRenderer.invoke('voice:close'),
    cancel: (): Promise<void> => ipcRenderer.invoke('voice:cancel'),
    setMode: (mode: VoiceSettings['mode']): Promise<void> => ipcRenderer.invoke('voice:setMode', mode),
    audio: (data: ArrayBuffer, mime: string): Promise<void> => ipcRenderer.invoke('voice:audio', data, mime),
    text: (text: string): Promise<void> => ipcRenderer.invoke('voice:text', text),
    openConversation: (): Promise<void> => ipcRenderer.invoke('voice:openConversation'),
    onState: (cb: (s: VoiceState) => void) => on<VoiceState>('voice:state', cb),
    onListen: (cb: () => void) => on<void>('voice:listen', cb),
    /** Main window: a voice conversation changed (refresh the list) or should be opened. */
    onConversation: (cb: (id: string) => void) => on<string>('voice:conversation', cb),
    onOpenConversation: (cb: (id: string) => void) => on<string>('voice:openConversation', cb)
  },
  companion: {
    onMarks: (cb: (m: CompanionMark[]) => void) => on<CompanionMark[]>('companion:marks', cb)
  }
}

export type WrenApi = typeof api

contextBridge.exposeInMainWorld('wren', api)
