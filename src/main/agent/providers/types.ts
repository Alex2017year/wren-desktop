import type { Attachment, ChatMessage, Part, ProviderKind } from '@shared/types'
import { imChatText } from '../../im/format'

export interface ToolDecl {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export interface TurnInput {
  system: string
  history: ChatMessage[]
  tools: ToolDecl[]
  /** Offer computer use (screen, mouse, keyboard). */
  computer: boolean
  signal: AbortSignal
  /** Live snapshot of the assistant parts while streaming. */
  onPartial: (parts: Part[]) => void
}

export type StopReason = 'tool_use' | 'end_turn' | 'max_tokens' | 'refusal' | 'other'

export interface TurnOutput {
  parts: Part[]
  stopReason: StopReason
  providerData?: ChatMessage['providerData']
  meta: NonNullable<ChatMessage['meta']>
}

export interface Provider {
  readonly kind: ProviderKind
  readonly model: string
  /** Whether computer actions come as toolset members (name = member) or one `computer` tool. */
  readonly computerForm: 'toolset' | 'single'
  runTurn(input: TurnInput): Promise<TurnOutput>
}

/** Plain-text form of an attachment for the model. Page content is labelled as untrusted data. */
export function attachmentText(a: Attachment): string {
  switch (a.kind) {
    case 'element': {
      const attrs = Object.entries(a.attributes)
        .map(([k, v]) => `${k}="${v}"`)
        .join(' ')
      return [
        `<attached_element ref="${a.ref}" page="${a.pageUrl}">`,
        `Page title: ${a.pageTitle}`,
        `Element: <${a.tag}> role=${a.role || 'none'} name="${a.name}"`,
        `CSS selector: ${a.selector}`,
        attrs ? `Attributes: ${attrs}` : '',
        `Box (CSS px): x=${Math.round(a.rect.x)} y=${Math.round(a.rect.y)} w=${Math.round(a.rect.width)} h=${Math.round(a.rect.height)}`,
        a.text ? `Text: ${a.text}` : '',
        'outerHTML:',
        a.outerHTML,
        '</attached_element>'
      ]
        .filter(Boolean)
        .join('\n')
    }
    case 'page':
      return `<attached_page url="${a.url}" title="${a.title}"${a.truncated ? ' truncated="true"' : ''}>\n${a.text}\n</attached_page>`
    case 'app':
      return `<attached_app name="${a.appName}" bundle="${a.bundleId}">\n${a.tree}\n</attached_app>`
    case 'image':
      return `<attached_image label="${a.label}"/>`
    case 'im':
      return imChatText(a)
    case 'file':
      if (a.text !== undefined) return `<attached_file name="${a.name}" type="${a.mediaType}">\n${a.text}\n</attached_file>`
      return `<attached_file name="${a.name}" type="${a.mediaType}"/>`
  }
}

/** Map a stored tool call to a computer member, whichever form produced it. */
export function asComputerCall(
  p: { name: string; input: unknown; toolset?: 'computer' }
): { member: string; input: Record<string, unknown> } | null {
  const input = (p.input ?? {}) as Record<string, unknown>
  if (p.toolset === 'computer') return { member: p.name, input }
  if (p.name === 'computer' && typeof input.action === 'string') {
    const { action, ...rest } = input
    return { member: action as string, input: rest }
  }
  return null
}

export const NOT_EXECUTED_AFTER_FAILURE = 'Not executed: an earlier computer action in this turn failed.'
export const NOT_EXECUTED_INTERRUPTED = 'Not executed: the run was interrupted.'
