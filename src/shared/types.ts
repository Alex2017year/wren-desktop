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
  meta?: { model?: string; stopReason?: string; inputTokens?: number; outputTokens?: number }
}

export interface Conversation {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: ChatMessage[]
  /** Computer use (screen + mouse + keyboard + Accessibility) allowed in this conversation. */
  computerUse: boolean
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
}

export interface PermissionStatus {
  platform: string
  helperFound: boolean
  accessibility: boolean | null
  screenRecording: boolean | null
}

export interface HudState {
  activity: string
  paused: boolean
}
