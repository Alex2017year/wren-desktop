// Types shared by the main process, the preload bridge and the renderer.
// The chat history is stored in a provider-neutral shape; each provider adapter
// converts it to its own wire format (see src/main/agent/providers).

export type Role = 'user' | 'assistant'

export interface ImageData {
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
  /** base64, no data: prefix */
  data: string
}

/** Context the user attached to a message: a picked page element, a whole page, a native app, an image. */
export type Attachment =
  | {
      kind: 'element'
      id: string
      label: string
      pageUrl: string
      pageTitle: string
      /** Agent ref stamped on the element (data-wren-ref), usable with browser_* tools. */
      ref: string
      tag: string
      role: string
      name: string
      text: string
      selector: string
      attributes: Record<string, string>
      outerHTML: string
      rect: { x: number; y: number; width: number; height: number }
      image?: ImageData
    }
  | { kind: 'page'; id: string; label: string; url: string; title: string; text: string; truncated: boolean }
  | { kind: 'app'; id: string; label: string; appName: string; bundleId: string; tree: string }
  | { kind: 'image'; id: string; label: string; image: ImageData }
  /** The chat open in an IM tab (WhatsApp, Telegram, Slack…), captured when the message was sent. */
  | { kind: 'im'; id: string; label: string; app: string; chatTitle: string; url: string; messages: ImMessage[]; capturedAt: number }
  /** A file from disk: text-like files carry `text`, PDFs carry base64 `data`. */
  | { kind: 'file'; id: string; label: string; name: string; mediaType: string; size: number; text?: string; data?: string }

export type ToolResultContent = { type: 'text'; text: string } | { type: 'image'; image: ImageData }

export type Part =
  | { type: 'text'; text: string }
  | { type: 'image'; image: ImageData }
  | { type: 'attachment'; attachment: Attachment }
  /** Summarized reasoning, display only. The provider's raw blocks are replayed from `providerData`. */
  | { type: 'thinking'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown; toolset?: 'computer' }
  | {
      type: 'tool_result'
      toolCallId: string
      name: string
      toolset?: 'computer'
      content: ToolResultContent[]
      isError?: boolean
    }
  | { type: 'notice'; level: 'info' | 'warning' | 'error'; text: string }
  /**
   * Marks a context compaction. Messages before this marker were summarized into `summary`; only
   * the summary and the messages after the marker are sent to the model. The originals stay in
   * the stored conversation so the user can read them.
   */
  | {
      type: 'compaction'
      summary: string
      /** auto: near the context limit; manual: the user asked; overflow: the model rejected a too-long request. */
      trigger: 'auto' | 'manual' | 'overflow'
      /** How many messages (since the previous marker) this summary replaced. */
      covered: number
      /** Estimated context size before and after, in tokens. */
      tokensBefore?: number
      tokensAfter?: number
    }

export interface ChatMessage {
  id: string
  role: Role
  parts: Part[]
  createdAt: number
  /**
   * Raw assistant content exactly as the provider returned it. The Anthropic adapter replays it
   * unchanged so thinking blocks stay valid (the API requires an append-only history).
   */
  providerData?: { anthropic?: { model: string; content: unknown[] } }
  meta?: {
    model?: string
    stopReason?: string
    inputTokens?: number
    outputTokens?: number
    /** Everything the request sent (system, tools, history), cached or not, as the provider counted it. */
    contextTokens?: number
  }
}

/** 'chat': plain conversation, no tools. 'work': browser, plugins and (optionally) computer use. */
export type ConvMode = 'chat' | 'work'

export interface Conversation {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: ChatMessage[]
  /** Computer use (screen + mouse + keyboard + Accessibility) allowed in this conversation. */
  computerUse: boolean
  mode?: ConvMode
  /** Plugin ids switched off for this conversation ('builtin:browser', or a plugin id). */
  disabledPlugins?: string[]
  /** Guide mode: Wren looks at the screen and points, but never clicks or types. */
  guide?: boolean
  /** Started from the voice bar: replies should be short. */
  voice?: boolean
}

export interface ConversationSummary {
  id: string
  title: string
  updatedAt: number
}

export type ProviderKind = 'anthropic' | 'openai' | 'deepseek'
/** DeepSeek `reasoning_effort`: 'none' turns thinking off. */
export type DeepSeekEffort = 'none' | 'low' | 'high' | 'max'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export interface Settings {
  provider: ProviderKind
  anthropic: { model: string; baseURL: string; effort: Effort; hasKey: boolean }
  openai: { model: string; baseURL: string; hasKey: boolean }
  deepseek: { model: string; baseURL: string; effort: DeepSeekEffort; hasKey: boolean }
  /** Longest edge of screenshots sent to the model, in pixels. */
  screenshotMaxEdge: number
  /** Minimize the main window while the agent drives the Mac, so it does not cover target apps. */
  hideWindowDuringComputerUse: boolean
  /** Max model round trips per user message. */
  maxSteps: number
  /** 'session': ask once per turn before the first computer action. 'every': ask before every computer action. */
  computerApproval: 'session' | 'every'
  /** Browser fill-only mode: the agent fills in forms but never submits; the user reviews and submits. */
  browserFillOnly: boolean
  /** How the user likes their IM replies written (tone, length, language). Used for reply suggestions. */
  imReplyStyle: string
  voice: VoiceSettings
  memory: MemorySettings
  background: BackgroundSettings
  compaction: CompactionSettings
}

/** Keeping Wren alive for scheduled tasks when its window is closed. */
export interface BackgroundSettings {
  /** Closing the window hides it; Wren keeps running in the tray (menu bar) so scheduled tasks still run. */
  keepRunning: boolean
  /** Start Wren hidden when you log in (macOS and Windows only). */
  openAtLogin: boolean
}

/** Context compaction: summarize earlier messages when a conversation nears the model's context window. */
export interface CompactionSettings {
  /** Compact on its own when the context reaches `threshold` of the window. */
  auto: boolean
  /** Percent of the context window (50 to 95) at which auto compaction starts. */
  threshold: number
  /** Context window in tokens; 0 = pick from the model name. */
  contextWindow: number
}

/** How full a conversation's context is, for the usage pill. */
export interface ContextUsage {
  tokens: number
  window: number
  /** Whether `tokens` came from the provider's own count (otherwise estimated). */
  measured: boolean
}

/** Long-term memory across conversations. */
export interface MemorySettings {
  /** Put your rules and Wren's notes into every conversation, and let Wren add notes. */
  enabled: boolean
  /** Wren saves and changes notes on its own (shown in the chat). Off: it asks you first each time. */
  autoSave: boolean
}

/** Talk to Wren from anywhere: a global shortcut opens a small voice bar. */
export interface VoiceSettings {
  enabled: boolean
  /** Electron accelerator, e.g. "Alt+Space". */
  shortcut: string
  /**
   * 'openai': any OpenAI-compatible /audio/transcriptions endpoint. 'local': a Whisper server on this Mac (127.0.0.1 only).
   * 'deepseek': DeepSeek's /v1/tools/asr (WAV or Ogg Opus only); uses the DeepSeek model key when no voice key is saved.
   */
  engine: 'openai' | 'local' | 'deepseek'
  baseURL: string
  model: string
  /** ISO 639-1 code passed to speech-to-text, e.g. "zh"; empty lets the engine detect it. */
  language: string
  /** 'drive': Wren acts. 'guide': Wren points and explains, never acts. */
  mode: 'drive' | 'guide'
  hasKey: boolean
}

export type VoicePhase = 'listening' | 'transcribing' | 'working' | 'done' | 'error' | 'idle'

export interface VoiceState {
  phase: VoicePhase
  /** What the user said (after speech-to-text). */
  heard?: string
  /** One line on what happened: the instant command that ran, or that Wren took it. */
  status?: string
  /** Wren's answer when the request went to the agent. */
  reply?: string
  /** The conversation the request went to, if any. */
  conversationId?: string
  mode: 'drive' | 'guide'
  /** Speech-to-text is set up; otherwise the bar only offers typing. */
  sttReady: boolean
}

/** A mark the companion overlay draws on screen, in global points. */
export interface CompanionMark {
  x: number
  y: number
  label?: string
  kind: 'point' | 'act'
}

export interface SettingsUpdate {
  provider?: ProviderKind
  anthropic?: Partial<Omit<Settings['anthropic'], 'hasKey'>> & { apiKey?: string | null }
  openai?: Partial<Omit<Settings['openai'], 'hasKey'>> & { apiKey?: string | null }
  deepseek?: Partial<Omit<Settings['deepseek'], 'hasKey'>> & { apiKey?: string | null }
  screenshotMaxEdge?: number
  hideWindowDuringComputerUse?: boolean
  maxSteps?: number
  computerApproval?: Settings['computerApproval']
  browserFillOnly?: boolean
  imReplyStyle?: string
  voice?: Partial<Omit<VoiceSettings, 'hasKey'>> & { apiKey?: string | null }
  memory?: Partial<MemorySettings>
  background?: Partial<BackgroundSettings>
  compaction?: Partial<CompactionSettings>
}

export type AgentState =
  | { status: 'idle' }
  | { status: 'running'; step: number; activity?: string }
  | { status: 'computer'; step: number; activity?: string }

export interface AgentEvent {
  conversationId: string
  /** Full snapshot of the message being produced (cheap enough; throttled in main). */
  message?: ChatMessage
  /** A message that is complete and persisted. */
  committed?: ChatMessage
  state?: AgentState
  error?: string
  done?: boolean
  /** The conversation's messages changed in place (a compaction marker was inserted): replace the list. */
  messages?: ChatMessage[]
}

export interface PermissionStatus {
  platform: string
  helperFound: boolean
  accessibility: boolean | null
  screenRecording: boolean | null
  /** Linux: why computer use cannot run here (missing tool, Wayland session). */
  problem?: string
}

export interface HudState {
  activity: string
  paused: boolean
  /** Guide mode: Wren is only looking and pointing. */
  guide?: boolean
}

// ---------- plugins (MCP servers) ----------

export type ToolPolicy = 'allow' | 'ask' | 'off'
export type PluginTransport = 'stdio' | 'http'

export interface PluginToolInfo {
  name: string
  title?: string
  description: string
  readOnly: boolean
  policy: ToolPolicy
}

export interface PluginStatus {
  state: 'off' | 'connecting' | 'connected' | 'error'
  error?: string
  tools: PluginToolInfo[]
  /** Last lines the server wrote to stderr, for troubleshooting. */
  log: string[]
  server?: { name: string; version: string }
}

/** What the renderer sees of a plugin. Secret values (env, headers) never leave the main process. */
export interface PluginView {
  id: string
  name: string
  description: string
  icon: string
  transport: PluginTransport
  command: string
  args: string[]
  cwd: string
  url: string
  enabled: boolean
  source: 'user' | 'catalog' | 'claude-desktop'
  envKeys: string[]
  headerKeys: string[]
  status: PluginStatus
}

/** Add or edit a plugin. In env/headers, a value of null keeps the stored secret. */
export interface PluginInput {
  name: string
  description?: string
  icon?: string
  transport: PluginTransport
  command?: string
  args?: string[]
  cwd?: string
  url?: string
  env?: Record<string, string | null>
  headers?: Record<string, string | null>
  source?: PluginView['source']
}

export interface CatalogEntry {
  id: string
  name: string
  description: string
  icon: string
  transport: PluginTransport
  command?: string
  args?: string[]
  url?: string
  /** Fields the user fills in before adding: an env var, a header, or an extra command-line argument. */
  fields?: Array<{ kind: 'env' | 'header' | 'arg'; key: string; label: string; placeholder?: string; secret?: boolean; prefix?: string }>
  requires?: string
  homepage: string
}

export interface ImportCandidate {
  name: string
  input: PluginInput
  exists: boolean
}

// ---------- IM (web apps in the right panel) ----------

export interface ImMessage {
  sender: string
  text: string
  time?: string
  /** in: from the other person; out: sent by the user. */
  direction: 'in' | 'out' | 'unknown'
}

/** CSS selectors that tell Wren how to read one IM web app. Each list is tried in order. */
export interface ImSelectors {
  chatTitle: string[]
  message: string[]
  text: string[]
  sender?: string[]
  time?: string[]
  /** Matches a message row (or something inside it) that the user sent. */
  outgoing?: string[]
  input: string[]
  /** WhatsApp Web puts "[time, date] Sender: " in a data-pre-plain-text attribute. */
  prePlainText?: boolean
}

export interface ImExtension {
  id: string
  name: string
  /** One or two characters shown on the tile. */
  glyph: string
  /** Tile colour, CSS. */
  color: string
  homeUrl: string
  /** Hostnames this extension reads (subdomains included). */
  hosts: string[]
  builtin: boolean
  enabled: boolean
  /** Without selectors the generic reader is used. */
  selectors?: ImSelectors
  note?: string
}

export interface ImExtensionInput {
  name: string
  glyph?: string
  color?: string
  homeUrl: string
  selectors?: ImSelectors
}

export interface ImSnapshot {
  tabId: string
  extensionId: string
  app: string
  url: string
  chatTitle: string
  messages: ImMessage[]
  inputFound: boolean
  capturedAt: number
  error?: string
}

export interface ImTabState {
  tabId: string
  extensionId: string
  autoSuggest: boolean
  snapshot: ImSnapshot | null
}

export interface ImSuggestions {
  tabId: string
  /** The incoming message the suggestions answer. */
  forText: string
  suggestions: string[]
  error?: string
  pending?: boolean
}

// ---------- browser ----------

export interface BrowserHistoryEntry {
  url: string
  title: string
  favicon?: string
  visits: number
  lastVisit: number
}

export type PanelTabKind = 'new' | 'web' | 'im' | 'deck' | 'sop'

export interface BrowserTabInfo {
  id: string
  kind: PanelTabKind
  url: string
  title: string
  active: boolean
  extensionId?: string
}

/** Requests the main process sends to the browser pane (answered with browser:commandResult). */
export type BrowserCommand =
  | { reqId: string; op: 'open'; url: string; newTab: boolean }
  | { reqId: string; op: 'switch'; tabId: string }
  | { reqId: string; op: 'close'; tabId: string }

export interface ConfirmRequest {
  title: string
  action: string
  details?: string
  /** Offer "always allow in this conversation". */
  allowAlways?: boolean
}
export type ConfirmAnswer = 'once' | 'always' | 'deny'

// ---------- knowledge sources (folders the user approved) ----------

export interface KnowledgeFolder {
  id: string
  path: string
  name: string
  enabled: boolean
  addedAt: number
  /** Filled after the folder has been read. */
  stats?: { files: number; passages: number; skipped: number; indexedAt: number; error?: string }
}

/** One passage of a file, as found by search. */
export interface KnowledgeHit {
  folderId: string
  folderName: string
  /** Absolute path of the file. */
  file: string
  /** Path inside the folder, for display. */
  relPath: string
  heading: string
  lineStart: number
  lineEnd: number
  text: string
  score: number
}

// ---------- grounded reply (有据回复) ----------

export interface GroundedSource {
  /** C1.. for chat messages, S1.. for file passages. */
  id: string
  kind: 'chat' | 'file'
  /** Short title for the card: sender and time, or file and heading. */
  label: string
  excerpt: string
  /** chat: the message key, used to scroll back to it. */
  messageKey?: string
  direction?: ImMessage['direction']
  file?: string
  relPath?: string
  folderName?: string
  lineStart?: number
  lineEnd?: number
}

export interface GroundedClaim {
  text: string
  sources: string[]
  /** ok: cited and passes the rules; unsupported: no valid source; blocked: breaks a rule. */
  status: 'ok' | 'unsupported' | 'blocked'
  issues: string[]
}

export interface GroundedMissing {
  what: string
  /** A question the user could ask the other person. */
  ask: string
}

export interface GroundedConflict {
  topic: string
  sources: string[]
  note: string
}

export type GateRule = 'cite' | 'figure' | 'authority' | 'conflict' | 'missing'

export interface GateIssue {
  rule: GateRule
  level: 'block' | 'warn'
  text: string
  claim?: number
}

/** The chat a draft was written for. */
export interface GroundedTarget {
  tabId: string
  app: string
  chatTitle: string
  /** Keys of the last few messages when the draft was made. */
  lastKeys: string[]
}

export interface GroundedDraft {
  id: string
  target: GroundedTarget
  draft: string
  claims: GroundedClaim[]
  missing: GroundedMissing[]
  conflicts: GroundedConflict[]
  sources: GroundedSource[]
  /** Folders that were searched, for the "读了什么" line. */
  folders: string[]
  gate: { ok: boolean; issues: GateIssue[] }
  createdAt: number
  /** Time from the request to this draft, in ms. */
  ms: number
  removedSources: string[]
  followUpOnly: boolean
}

export interface GroundedRequest {
  tabId?: string
  /** What the user wants the reply to do, optional. */
  instruction?: string
  /** Regenerate: the earlier draft whose sources and choices carry over. */
  fromDraftId?: string
  removedSources?: string[]
  /** Claims the user sent back, with why. */
  rejected?: { claim: string; note: string }[]
  /** Only ask the other person for what's missing; state no figures. */
  followUpOnly?: boolean
}

export type TargetStatus = 'ok' | 'switched' | 'new-messages' | 'taken-over' | 'gone'

export interface TargetCheck {
  status: TargetStatus
  /** The chat that is open now. */
  chatTitle: string
  /** Messages that arrived after the draft was made. */
  newMessages: ImMessage[]
  /** What is in the input box now. */
  inputText: string
  text: string
}

export interface GroundedInsertOptions {
  /** How to treat text the user typed into the input box. */
  mode?: 'replace' | 'append'
  /** Insert even though new messages came in after the draft. */
  allowNewMessages?: boolean
}

export interface GroundedMetricsSummary {
  drafts: number
  inserted: number
  /** Median ms from request to a draft that passed the rules. */
  medianMsToSendable: number | null
  /** Inserted drafts whose sent message was seen. */
  compared: number
  /** Of those, how many had a fact changed (a figure or date). */
  factEdits: number
  /** Average share of the text the user changed, 0..1. */
  avgEditRatio: number | null
}

// ---- 更新 PPT 指标页（P1） ----

export interface DeckDataInfo {
  path: string
  name: string
  rows: number
  columns: string[]
  dateColumn: string | null
  from: string | null
  to: string | null
  daily: boolean
  /** Left out by the user ("摘除"): kept in the list, not used. */
  removed: boolean
}

export interface DeckPeriod {
  from: string
  to: string
  prevFrom?: string
  prevTo?: string
}

export interface DeckSource {
  file: string
  column: string
  fn: string
  period: 'cur' | 'prev'
  from: string
  to: string
  rows: number
  value: number
}

export interface DeckIssue {
  level: 'block' | 'warn'
  text: string
  slot?: string
}

export type DeckSlotStatus = 'changed' | 'same' | 'kept' | 'missing' | 'unmapped' | 'error'

export interface DeckSlot {
  id: string
  kind: 'number' | 'period' | 'days' | 'word'
  label: string
  context: string
  oldText: string
  formula: string | null
  formulaFrom: 'auto' | 'model' | 'user' | 'text' | 'sop' | null
  why: string
  newText: string | null
  newValue: number | null
  oldValue: number | null
  sources: DeckSource[]
  status: DeckSlotStatus
  issues: DeckIssue[]
  /** The user chose to keep the old text. */
  kept: boolean
  /** For a "word" slot: whether the user accepted the suggested wording. */
  accepted?: boolean
}

export interface DeckAnalysis {
  id: string
  pptx: string
  pptxName: string
  slides: { index: number; title: string }[]
  slideIndex: number
  slideTitle: string
  data: DeckDataInfo[]
  period: DeckPeriod | null
  slots: DeckSlot[]
  issues: DeckIssue[]
  ok: boolean
  changed: number
  usedModel: boolean
  ms: number
  /** Formulas taken from a saved SOP for this slide, if one matched. */
  sop?: { title: string; applied: number }
}

export interface DeckRequest {
  pptx: string
  data: string[]
  slide?: string
  period?: DeckPeriod
}

export type DeckEdit =
  | { kind: 'formula'; slot: string; formula: string | null }
  | { kind: 'keep'; slot: string; keep: boolean }
  | { kind: 'text'; slot: string; text: string | null }
  | { kind: 'accept'; slot: string; accept: boolean }
  | { kind: 'removeData'; path: string; removed: boolean }
  | { kind: 'period'; period: DeckPeriod }

export interface DeckWriteResult {
  path: string
  name: string
  changed: number
  verified: number
  mismatches: string[]
  untouchedSlides: boolean
}

// ---- 总结成 SOP ----

/** One numbered item of a task's record, the only thing a SOP may cite. */
export interface SopRecordItem {
  /** R1, R2, ... */
  id: string
  kind: 'user' | 'assistant' | 'tool' | 'deck' | 'draft' | 'edit'
  /** Short label for the card: who and when, or which tool. */
  label: string
  text: string
}

export interface SopItem {
  id: string
  text: string
  /** Record ids this item came from. */
  refs: string[]
  /** ok: cites the record and its numbers are there; unsupported: no valid source or a number not in it. */
  status: 'ok' | 'unsupported'
  issues: string[]
  /** Written or rewritten by the user, so it needs no source. */
  mine?: boolean
}

export type SopSection = 'inputs' | 'steps' | 'checks' | 'pitfalls'

/** Formulas the user settled for one slide, so the next update recomputes in one click. */
export interface SopDeckRecipe {
  slideTitle: string
  pptxName: string
  formulas: { label: string; formula: string }[]
  kept: string[]
}

export interface SopDraft {
  id: string
  convId: string
  convTitle: string
  title: string
  goal: string
  triggers: string[]
  inputs: SopItem[]
  steps: SopItem[]
  checks: SopItem[]
  pitfalls: SopItem[]
  record: SopRecordItem[]
  deck: SopDeckRecipe[]
  gate: { ok: boolean; issues: string[] }
  createdAt: number
  ms: number
}

export interface SopEntry {
  id: string
  title: string
  goal: string
  triggers: string[]
  file: string
  name: string
  updatedAt: number
  steps: number
  deck: SopDeckRecipe[]
}

export interface SopMatch {
  entry: SopEntry
  score: number
}

export interface SopLibraryInfo {
  dir: string
  entries: SopEntry[]
  /** Whether the folder is also a knowledge source. */
  inKnowledge: boolean
}

/** A past conversation like this one, when no saved SOP covers it yet. */
export interface SopSimilar {
  convId: string
  title: string
}

/** What the renderer may change in a draft. The record itself always comes from the main process. */
export interface SopDraftEdit {
  title: string
  goal: string
  triggers: string[]
  inputs: SopItem[]
  steps: SopItem[]
  checks: SopItem[]
  pitfalls: SopItem[]
  deck: SopDeckRecipe[]
}

// ---------- long-term memory ----------

/** What a note is about; shown as a label and used to group notes in the prompt. */
export type MemoryKind = 'preference' | 'profile' | 'project' | 'other'

/** One note Wren keeps across conversations. */
export interface MemoryItem {
  id: string
  text: string
  kind: MemoryKind
  /** 'model': Wren wrote it in a conversation. 'user': you added or edited it on the memory page. */
  source: 'model' | 'user'
  createdAt: number
  updatedAt: number
  /** The conversation it was written in, if any. */
  convId?: string
}

export interface MemoryView {
  /** Your own rules, free Markdown (like CLAUDE.md). */
  rules: string
  items: MemoryItem[]
  /** Folder the two files live in. */
  dir: string
}

// ---- 定时任务: tasks Wren runs on its own at set times, even with the window closed. ----

/** When a scheduled task runs. Times are local to this computer. */
export type TaskSchedule =
  | { kind: 'once'; at: number }
  /** days: 0 = Sunday … 6 = Saturday; empty or missing = every day. time: "HH:MM". */
  | { kind: 'daily'; time: string; days?: number[] }
  | { kind: 'interval'; minutes: number }

export type TaskNotify = 'always' | 'failure' | 'never'

export interface ScheduledTask {
  id: string
  name: string
  /** What Wren is asked to do each time, as if typed in a new message. */
  prompt: string
  schedule: TaskSchedule
  enabled: boolean
  /** 'new': each run gets its own conversation. 'same': runs continue one conversation (conversationId). */
  target: 'new' | 'same'
  conversationId?: string
  notify: TaskNotify
  /** Who made it: you on the page, or Wren from a conversation (after you approved). */
  source: 'user' | 'model'
  createdAt: number
  updatedAt: number
  /** Next time it is due; null when it will not run again (a finished one-off, or switched off). */
  nextRunAt: number | null
}

export type TaskRunStatus = 'running' | 'ok' | 'error' | 'skipped' | 'missed' | 'stopped'

export interface TaskRun {
  id: string
  taskId: string
  taskName: string
  /** When it was due (for manual runs: when it was started). */
  dueAt: number
  startedAt: number
  endedAt?: number
  status: TaskRunStatus
  conversationId?: string
  /** First lines of Wren's answer, or why it failed or was skipped. */
  summary?: string
  /** It ran late because Wren was not running (or the computer slept) at the due time. */
  late?: boolean
  manual?: boolean
}

export interface TaskInput {
  name: string
  prompt: string
  schedule: TaskSchedule
  enabled?: boolean
  target?: 'new' | 'same'
  conversationId?: string
  notify?: TaskNotify
}

export interface SchedulerView {
  tasks: ScheduledTask[]
  /** Newest first. */
  runs: TaskRun[]
  /** The task running now, if any (runs go one at a time). */
  runningTaskId: string | null
  /** System notifications work here. */
  notificationsSupported: boolean
  platform: string
}
