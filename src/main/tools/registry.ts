import type { BrowserController } from '../browser/controller'
import type { MacHelper } from '../computer/macHelper'
import type { ScreenCapturer } from '../computer/screen'
import { browserTools } from './browserTools'
import { controlTools, macTools } from './macTools'
import type { ToolSpec } from './types'

export interface ToolDeps {
  browser: BrowserController
  helper: MacHelper
  capturer: ScreenCapturer
}

/** Custom (non-toolset) tools offered to the model. Mac tools only when computer use is on. */
export function buildTools(deps: ToolDeps, opts: { computerUse: boolean }): ToolSpec[] {
  const tools: ToolSpec[] = [...browserTools(deps.browser), ...controlTools()]
  if (opts.computerUse) tools.push(...macTools(deps.helper, deps.capturer))
  return tools as ToolSpec[]
}
