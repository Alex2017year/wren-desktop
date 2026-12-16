import type { Conversation } from '@shared/types'
import type { BrowserController } from '../browser/controller'
import type { MacHelper } from '../computer/macHelper'
import type { ScreenCapturer } from '../computer/screen'
import type { ImHub } from '../im/hub'
import { imTools } from '../im/tools'
import type { PluginManager } from '../plugins/manager'
import { browserTools } from './browserTools'
import { controlTools, macTools } from './macTools'
import type { ToolSpec } from './types'

export interface ToolDeps {
  browser: BrowserController
  helper: MacHelper
  capturer: ScreenCapturer
  plugins?: PluginManager
  im?: ImHub
}

export const BUILTIN_BROWSER = 'builtin:browser'
export const BUILTIN_IM = 'builtin:im'

/**
 * Custom (non-toolset) tools offered to the model for one conversation.
 * Chat mode gets none. Built-in groups and plugins can be switched off per conversation.
 */
export function buildTools(deps: ToolDeps, conv: Pick<Conversation, 'mode' | 'computerUse' | 'disabledPlugins'>): ToolSpec[] {
  if (conv.mode === 'chat') return []
  const off = conv.disabledPlugins ?? []
  const tools: ToolSpec[] = [...controlTools()]
  if (!off.includes(BUILTIN_BROWSER)) tools.push(...browserTools(deps.browser))
  if (deps.im && !off.includes(BUILTIN_IM)) tools.push(...imTools(deps.im))
  if (conv.computerUse) tools.push(...macTools(deps.helper, deps.capturer))
  if (deps.plugins) tools.push(...deps.plugins.tools(off))
  return tools as ToolSpec[]
}
