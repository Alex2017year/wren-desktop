import { EventEmitter } from 'node:events'
import { randomUUID, createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { z } from 'zod'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type {
  ImageData,
  ImportCandidate,
  PluginInput,
  PluginStatus,
  PluginToolInfo,
  PluginView,
  ToolPolicy,
  ToolResultContent
} from '@shared/types'
import { decryptMap, encryptMap, mergeSecrets, readJSON, writeJSON } from '../util/files'
import { loginShellEnv } from '../util/shellEnv'
import { defineTool, ToolDeclined, type ToolSpec } from '../tools/types'
import { CATALOG, catalogInput } from './catalog'
import { parseMcpConfig, readClaudeDesktopServers } from './importConfig'

interface StoredPlugin {
  id: string
  name: string
  description: string
  icon: string
  transport: 'stdio' | 'http'
  command: string
  args: string[]
  cwd: string
  url: string
  enabled: boolean
  source: PluginView['source']
  /** Encrypted JSON maps (OS keychain). */
  secretEnv?: string
  secretHeaders?: string
  toolPolicy: Record<string, ToolPolicy>
  createdAt: number
}

interface McpTool {
  name: string
  title?: string
  description?: string
  inputSchema: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string }
}

interface Connection {
  client: Client | null
  transport: Transport | null
  status: PluginStatus
  tools: McpTool[]
  closing: boolean
  retries: number
}

const SUPPORTED_IMAGE = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const TOOL_TIMEOUT_MS = 5 * 60_000

/** Model-facing tool names must match ^[a-zA-Z0-9_-]{1,64}$. */
export function slug(s: string): string {
  const out = s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
  return out || 'plugin'
}

export function mcpToolName(pluginSlug: string, tool: string): string {
  const name = `mcp__${pluginSlug}__${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}`
  if (name.length <= 64) return name
  const hash = createHash('sha1').update(name).digest('hex').slice(0, 6)
  return `${name.slice(0, 57)}_${hash}`
}

/** MCP schemas are JSON Schema already; make sure the top level is what both model APIs accept. */
export function cleanSchema(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  const s: Record<string, unknown> = { ...(schema ?? {}) }
  delete s.$schema
  if (s.type !== 'object') return { type: 'object', properties: {} }
  if (!s.properties) s.properties = {}
  return s
}

/** Convert an MCP tool result into our tool result parts. */
export function convertResult(result: { content?: unknown[]; structuredContent?: unknown; isError?: boolean }): ToolResultContent[] {
  const out: ToolResultContent[] = []
  for (const raw of result.content ?? []) {
    const c = raw as Record<string, any>
    if (c.type === 'text') out.push({ type: 'text', text: String(c.text ?? '') })
    else if (c.type === 'image' && SUPPORTED_IMAGE.includes(c.mimeType))
      out.push({ type: 'image', image: { mediaType: c.mimeType as ImageData['mediaType'], data: String(c.data) } })
    else if (c.type === 'image') out.push({ type: 'text', text: `[image of type ${c.mimeType} omitted]` })
    else if (c.type === 'audio') out.push({ type: 'text', text: `[audio of type ${c.mimeType} omitted]` })
    else if (c.type === 'resource_link') out.push({ type: 'text', text: `Resource: ${c.name ?? ''} ${c.uri}`.trim() })
    else if (c.type === 'resource') {
      const r = c.resource ?? {}
      out.push({ type: 'text', text: typeof r.text === 'string' ? `Resource ${r.uri}:\n${r.text}` : `Resource ${r.uri} (${r.mimeType ?? 'binary'})` })
    }
  }
  if (!out.length && result.structuredContent !== undefined)
    out.push({ type: 'text', text: JSON.stringify(result.structuredContent, null, 2) })
  if (!out.length) out.push({ type: 'text', text: result.isError ? 'Tool failed.' : 'OK' })
  return out
}

const expandHome = (p: string): string => (p.startsWith('~') ? homedir() + p.slice(1) : p)

/**
 * Plugins are MCP servers (the format Claude Desktop, Claude Code and Cursor use). Each enabled
 * plugin gets a live client; its tools are offered to the model as mcp__<plugin>__<tool>.
 */
export class PluginManager extends EventEmitter {
  private plugins: StoredPlugin[] = []
  private conns = new Map<string, Connection>()
  /** "conversationId:toolName" pairs the user allowed for the rest of a conversation. */
  private allowedInConversation = new Set<string>()

  constructor(private file: string) {
    super()
  }

  async init(): Promise<void> {
    this.plugins = (await readJSON<StoredPlugin[]>(this.file)) ?? []
    for (const p of this.plugins) if (p.enabled) void this.connect(p.id)
  }

  private async save(): Promise<void> {
    await writeJSON(this.file, this.plugins)
  }

  private changed(): void {
    this.emit('changed')
  }

  private get(id: string): StoredPlugin {
    const p = this.plugins.find((x) => x.id === id)
    if (!p) throw new Error('插件不存在')
    return p
  }

  private policy(p: StoredPlugin, t: McpTool): ToolPolicy {
    return p.toolPolicy[t.name] ?? (t.annotations?.readOnlyHint ? 'allow' : 'ask')
  }

  private statusOf(p: StoredPlugin): PluginStatus {
    const c = this.conns.get(p.id)
    if (!p.enabled || !c) return { state: 'off', tools: [], log: c?.status.log ?? [] }
    const tools: PluginToolInfo[] = c.tools.map((t) => ({
      name: t.name,
      title: t.title ?? t.annotations?.title,
      description: t.description ?? '',
      readOnly: !!t.annotations?.readOnlyHint,
      policy: this.policy(p, t)
    }))
    return { ...c.status, tools }
  }

  list(): PluginView[] {
    return this.plugins.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      icon: p.icon,
      transport: p.transport,
      command: p.command,
      args: p.args,
      cwd: p.cwd,
      url: p.url,
      enabled: p.enabled,
      source: p.source,
      envKeys: Object.keys(decryptMap(p.secretEnv)),
      headerKeys: Object.keys(decryptMap(p.secretHeaders)),
      status: this.statusOf(p)
    }))
  }

  catalog() {
    return CATALOG
  }

  private validate(input: PluginInput): void {
    if (!input.name.trim()) throw new Error('请填写插件名称')
    if (input.transport === 'stdio' && !input.command?.trim()) throw new Error('请填写启动命令')
    if (input.transport === 'http') {
      let u: URL
      try {
        u = new URL(input.url ?? '')
      } catch {
        throw new Error('地址不是有效的 URL')
      }
      if (!/^https?:$/.test(u.protocol)) throw new Error('地址需要以 https:// 或 http:// 开头')
    }
  }

  async add(input: PluginInput): Promise<PluginView> {
    this.validate(input)
    const p: StoredPlugin = {
      id: randomUUID(),
      name: input.name.trim(),
      description: input.description?.trim() ?? '',
      icon: input.icon || '🔌',
      transport: input.transport,
      command: input.command?.trim() ?? '',
      args: input.args ?? [],
      cwd: input.cwd?.trim() ?? '',
      url: input.url?.trim() ?? '',
      enabled: true,
      source: input.source ?? 'user',
      secretEnv: encryptMap(mergeSecrets({}, input.env)),
      secretHeaders: encryptMap(mergeSecrets({}, input.headers)),
      toolPolicy: {},
      createdAt: Date.now()
    }
    this.plugins.push(p)
    await this.save()
    void this.connect(p.id)
    this.changed()
    return this.list().find((x) => x.id === p.id)!
  }

  async addFromCatalog(entryId: string, values: Record<string, string>): Promise<PluginView> {
    const entry = CATALOG.find((e) => e.id === entryId)
    if (!entry) throw new Error('目录里没有这个插件')
    return this.add(catalogInput(entry, values))
  }

  async update(id: string, input: PluginInput): Promise<void> {
    this.validate(input)
    const p = this.get(id)
    p.name = input.name.trim()
    p.description = input.description?.trim() ?? p.description
    p.icon = input.icon || p.icon
    p.transport = input.transport
    p.command = input.command?.trim() ?? ''
    p.args = input.args ?? []
    p.cwd = input.cwd?.trim() ?? ''
    p.url = input.url?.trim() ?? ''
    p.secretEnv = encryptMap(mergeSecrets(decryptMap(p.secretEnv), input.env))
    p.secretHeaders = encryptMap(mergeSecrets(decryptMap(p.secretHeaders), input.headers))
    await this.save()
    if (p.enabled) await this.reconnect(id)
    this.changed()
  }

  async remove(id: string): Promise<void> {
    await this.disconnect(id)
    this.plugins = this.plugins.filter((p) => p.id !== id)
    await this.save()
    this.changed()
  }

  async setEnabled(id: string, on: boolean): Promise<void> {
    const p = this.get(id)
    p.enabled = on
    await this.save()
    if (on) void this.connect(id)
    else await this.disconnect(id)
    this.changed()
  }

  async setToolPolicy(id: string, tool: string, policy: ToolPolicy): Promise<void> {
    const p = this.get(id)
    p.toolPolicy[tool] = policy
    await this.save()
    this.changed()
  }

  async reconnect(id: string): Promise<void> {
    await this.disconnect(id)
    await this.connect(id)
  }

  /** Servers from Claude Desktop's config, or from pasted JSON, ready to add. */
  async importCandidates(json?: string): Promise<ImportCandidate[]> {
    const found = json ? parseMcpConfig(JSON.parse(json)) : await readClaudeDesktopServers()
    return found.map((f) => ({ ...f, exists: this.plugins.some((p) => p.name === f.name) }))
  }

  private async transportFor(p: StoredPlugin, conn: Connection, useSse = false): Promise<Transport> {
    if (p.transport === 'http') {
      const headers = decryptMap(p.secretHeaders)
      const url = new URL(p.url)
      if (useSse) return new SSEClientTransport(url, { requestInit: { headers } })
      return new StreamableHTTPClientTransport(url, { requestInit: { headers } })
    }
    const env = { ...(await loginShellEnv()), ...decryptMap(p.secretEnv) }
    const t = new StdioClientTransport({
      command: expandHome(p.command),
      args: p.args.map(expandHome),
      env,
      cwd: p.cwd ? expandHome(p.cwd) : homedir(),
      stderr: 'pipe'
    })
    t.stderr?.on('data', (chunk: Buffer) => {
      const lines = chunk.toString('utf8').split('\n').map((l) => l.trimEnd()).filter(Boolean)
      conn.status.log.push(...lines)
      if (conn.status.log.length > 80) conn.status.log.splice(0, conn.status.log.length - 80)
    })
    return t
  }

  private async connect(id: string): Promise<void> {
    const p = this.get(id)
    const prev = this.conns.get(id)
    const conn: Connection = {
      client: null,
      transport: null,
      status: { state: 'connecting', tools: [], log: prev?.status.log ?? [] },
      tools: [],
      closing: false,
      retries: prev?.retries ?? 0
    }
    this.conns.set(id, conn)
    this.changed()
    const attempt = async (useSse: boolean): Promise<void> => {
      const client = new Client({ name: 'Wren', version: '0.2.0' }, { capabilities: {} })
      const transport = await this.transportFor(p, conn, useSse)
      conn.client = client
      conn.transport = transport
      await client.connect(transport, { timeout: 60_000 })
    }
    try {
      try {
        await attempt(false)
      } catch (e) {
        // Older remote servers only speak the SSE transport.
        if (p.transport !== 'http') throw e
        await conn.client?.close().catch(() => {})
        await attempt(true)
      }
      if (this.conns.get(id) !== conn) return
      const client = conn.client!
      const tools: McpTool[] = []
      let cursor: string | undefined
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined)
        tools.push(...(page.tools as McpTool[]))
        cursor = page.nextCursor
      } while (cursor)
      conn.tools = tools
      const v = client.getServerVersion()
      conn.status = { state: 'connected', tools: [], log: conn.status.log, server: v ? { name: v.name, version: v.version } : undefined }
      conn.retries = 0
      client.onclose = () => {
        if (conn.closing || this.conns.get(id) !== conn) return
        conn.status = { ...conn.status, state: 'error', error: '连接已断开' }
        this.changed()
        // Restart a crashed server a few times, backing off.
        if (conn.retries < 3) {
          conn.retries++
          setTimeout(() => {
            if (this.conns.get(id) === conn && this.get(id).enabled) void this.connect(id)
          }, 2000 * conn.retries)
        }
      }
    } catch (e) {
      if (this.conns.get(id) !== conn) return
      const msg = e instanceof Error ? e.message : String(e)
      const hint = /ENOENT|spawn/.test(msg) ? `（找不到命令「${p.command}」，请确认已安装）` : ''
      conn.status = { state: 'error', error: msg + hint, tools: [], log: conn.status.log }
      await conn.client?.close().catch(() => {})
    }
    this.changed()
  }

  private async disconnect(id: string): Promise<void> {
    const c = this.conns.get(id)
    if (!c) return
    c.closing = true
    this.conns.delete(id)
    await c.client?.close().catch(() => {})
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.conns.keys()].map((id) => this.disconnect(id)))
  }

  /** Names of connected plugins with the tool prefix they use, for the system prompt. */
  activeSummaries(disabled: string[] = []): Array<{ name: string; prefix: string; description: string }> {
    return this.plugins
      .filter((p) => p.enabled && !disabled.includes(p.id) && this.conns.get(p.id)?.status.state === 'connected')
      .map((p) => ({ name: p.name, prefix: `mcp__${this.slugFor(p)}__`, description: p.description }))
  }

  private slugFor(p: StoredPlugin): string {
    const base = slug(p.name)
    const clash = this.plugins.some((o) => o.id !== p.id && slug(o.name) === base && o.createdAt < p.createdAt)
    return clash ? `${base}_${p.id.slice(0, 4)}` : base
  }

  /** Tools of every connected plugin not switched off for this conversation. */
  tools(disabled: string[] = []): ToolSpec[] {
    const out: ToolSpec[] = []
    for (const p of this.plugins) {
      if (!p.enabled || disabled.includes(p.id)) continue
      const c = this.conns.get(p.id)
      if (!c || c.status.state !== 'connected') continue
      const pslug = this.slugFor(p)
      for (const t of c.tools) {
        if (this.policy(p, t) === 'off') continue
        out.push(this.toolSpec(p, t, mcpToolName(pslug, t.name)))
      }
    }
    return out
  }

  private toolSpec(p: StoredPlugin, t: McpTool, name: string): ToolSpec {
    const schema = cleanSchema(t.inputSchema)
    const required = Array.isArray(schema.required) ? (schema.required as string[]) : []
    return defineTool({
      name,
      group: 'plugin',
      description: `[${p.name}] ${t.description ?? t.title ?? t.name}`.slice(0, 1024),
      schema: z.record(z.string(), z.unknown()),
      jsonSchema: schema,
      describe: () => `${p.icon} ${p.name} · ${t.annotations?.title ?? t.title ?? t.name}`,
      run: async (input, ctx) => {
        const missing = required.filter((k) => !(k in input))
        if (missing.length) throw new Error(`Missing required argument(s): ${missing.join(', ')}. Send the call again with them.`)
        const key = `${ctx.conversationId}:${name}`
        if (this.policy(p, t) === 'ask' && !this.allowedInConversation.has(key)) {
          const args = JSON.stringify(input, null, 2)
          const answer = await ctx.confirm({
            title: `插件「${p.name}」想使用工具`,
            action: t.annotations?.title ?? t.title ?? t.name,
            details: args.length > 1200 ? `${args.slice(0, 1200)}…` : args,
            allowAlways: true
          })
          if (answer === 'deny') throw new ToolDeclined('The user did not allow this tool call. Ask them how to proceed.')
          if (answer === 'always') this.allowedInConversation.add(key)
        }
        const c = this.conns.get(p.id)
        if (!c?.client || c.status.state !== 'connected') throw new Error(`Plugin "${p.name}" is not connected.`)
        const result = await c.client.callTool({ name: t.name, arguments: input }, undefined, {
          signal: ctx.signal,
          timeout: TOOL_TIMEOUT_MS,
          resetTimeoutOnProgress: true
        })
        const content = convertResult(result as Parameters<typeof convertResult>[0])
        if (result.isError) throw new Error(content.map((x) => (x.type === 'text' ? x.text : '')).join('\n') || 'Tool failed.')
        return content
      }
    })
  }
}
