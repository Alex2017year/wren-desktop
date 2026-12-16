import type { DeepSeekEffort } from '@shared/types'
/** Model capability checks for the Anthropic adapter. Unknown models get the conservative path. */

/** Models that take the `computer_toolset_20260801` tool. */
const TOOLSET_MODELS = /^claude-(fable-5-2|mythos-5-2|opus-5-5|sonnet-5-5|haiku-5-5)(\b|$)/

/** Models whose refusals can fall back server-side with `fallbacks: "default"`. */
const FALLBACK_MODELS = /^claude-(opus-5-5|fable-5-2|fable-5-1|opus-5|sonnet-5-5)$/

/** Models that take adaptive thinking and `output_config.effort`. */
const ADAPTIVE_MODELS = /^claude-(fable-5|mythos-5|opus-5|opus-4-[678]|sonnet-5|sonnet-4-6|haiku-5-5)/

export const supportsComputerToolset = (model: string): boolean => TOOLSET_MODELS.test(model)
export const supportsFallbacks = (model: string): boolean => FALLBACK_MODELS.test(model)
export const supportsAdaptiveThinking = (model: string): boolean => ADAPTIVE_MODELS.test(model)

export const ANTHROPIC_MODEL_CHOICES = [
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'claude-fable-5-2'
]

/** DeepSeek models (OpenAI-compatible endpoint). `deepseek-v4-pro` is text-only; `deepseek-flash` and vision builds take images. */
export const DEEPSEEK_MODEL_CHOICES = ['deepseek-flash', 'deepseek-v4-pro']
const DEEPSEEK_IMAGE_MODELS = /^deepseek-(flash|.*vision)/
export const deepseekAcceptsImages = (model: string): boolean => DEEPSEEK_IMAGE_MODELS.test(model)

/** Voice commands want quick steps: lighter DeepSeek thinking, unless the user turned thinking off. */
export const deepseekEffortFor = (effort: DeepSeekEffort, voice: boolean): DeepSeekEffort =>
  voice && effort !== 'none' ? 'low' : effort
