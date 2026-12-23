import { z } from 'zod'
import type { ConfirmAnswer, ConfirmRequest, ToolResultContent } from '@shared/types'

export type ToolGroup = 'browser' | 'mac' | 'control' | 'plugin' | 'im' | 'memory'

export interface ToolContext {
  signal: AbortSignal
  conversationId: string
  /** Called before a tool that acts on the Mac runs; throws if the user declines or stops. */
  ensureComputerSession: (activity: string) => Promise<void>
  setActivity: (activity: string) => void
  /** Ask the user to approve a step (a dialog in the app). */
  confirm: (req: ConfirmRequest) => Promise<ConfirmAnswer>
}

export interface ToolSpec<S extends z.ZodType = z.ZodType> {
  name: string
  description: string
  group: ToolGroup
  schema: S
  /** Raw JSON Schema sent to the model instead of one generated from `schema` (MCP tools). */
  jsonSchema?: Record<string, unknown>
  /** Short human label for the UI/HUD, e.g. "点击 e12". */
  describe: (input: z.infer<S>) => string
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolResultContent[]>
}

export function defineTool<S extends z.ZodType>(spec: ToolSpec<S>): ToolSpec<S> {
  return spec
}

export function text(t: string): ToolResultContent[] {
  return [{ type: 'text', text: t }]
}

/** JSON Schema for a tool's input, as both providers expect it (object at the top, no $schema key). */
export function toolInputSchema(t: ToolSpec): Record<string, unknown> {
  return t.jsonSchema ?? inputSchema(t.schema)
}

export function inputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' }) as Record<string, unknown>
  delete json.$schema
  if (json.type !== 'object') throw new Error('Tool input schema must be an object')
  return json
}

export class ToolDeclined extends Error {}
