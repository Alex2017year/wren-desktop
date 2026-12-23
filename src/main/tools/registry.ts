import type { Conversation } from '@shared/types'
import type { BrowserController } from '../browser/controller'
import type { DesktopHelper } from '../computer/desktopHelper'
import type { ScreenCapturer } from '../computer/screen'
import type { Companion } from '../computer/companion'
import { guideTools } from './guideTools'
import type { ImHub } from '../im/hub'
import { imTools } from '../im/tools'
import type { PluginManager } from '../plugins/manager'
import { browserTools } from './browserTools'
import { controlTools, macTools } from './macTools'
import type { ToolSpec } from './types'

export interface ToolDeps {
  browser: BrowserController
  helper: DesktopHelper
  capturer: ScreenCapturer
  plugins?: PluginManager
  im?: ImHub
  companion?: Companion
  /** Long-term memory tools, offered while memory is on. */
  memory?: { tools: ToolSpec[]; enabled: () => boolean }
  /** schedule_task: set up 定时任务 from a conversation. */
  scheduler?: ToolSpec[]
}

export const BUILTIN_BROWSER = 'builtin:browser'
export const BUILTIN_IM = 'builtin:im'

/**
 * Custom (non-toolset) tools offered to the model for one conversation.
 * Chat mode gets none. Built-in groups and plugins can be switched off per conversation.
 */
export function buildTools(deps: ToolDeps, conv: Pick<Conversation, 'mode' | 'computerUse' | 'disabledPlugins' | 'guide'>): ToolSpec[] {
  if (conv.mode === 'chat') return []
  const off = conv.disabledPlugins ?? []
  const tools: ToolSpec[] = [...controlTools()]
  if (!off.includes(BUILTIN_BROWSER)) tools.push(...browserTools(deps.browser))
  if (deps.im && !off.includes(BUILTIN_IM)) tools.push(...imTools(deps.im))
  if (conv.computerUse && conv.guide) {
    // Guide mode reads the screen and points; tools that act are left out.
    tools.push(...macTools(deps.helper, deps.capturer).filter((t) => t.name === 'mac_list_apps' || t.name === 'mac_ax_tree'))
    if (deps.companion) tools.push(...guideTools(deps.capturer, deps.companion))
  } else if (conv.computerUse) tools.push(...macTools(deps.helper, deps.capturer))
  if (deps.memory?.enabled()) tools.push(...deps.memory.tools)
  if (deps.scheduler) tools.push(...deps.scheduler)
  if (deps.plugins) tools.push(...deps.plugins.tools(off))
  return tools as ToolSpec[]
}
