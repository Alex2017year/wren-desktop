import { homedir } from 'node:os'
import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import type { PluginInput } from '@shared/types'

/** Where Claude Desktop keeps its MCP server list on each platform. */
export function claudeDesktopConfigPath(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
  return join(homedir(), '.config', 'Claude', 'claude_desktop_config.json')
}

type RawServer = {
  command?: unknown
  args?: unknown
  env?: unknown
  cwd?: unknown
  url?: unknown
  type?: unknown
  headers?: unknown
  disabled?: unknown
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const stringMap = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {}
  if (v && typeof v === 'object')
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) if (typeof val === 'string') out[k] = val
  return out
}

/**
 * Parse an MCP server list in the format Claude Desktop, Claude Code and Cursor use
 * ({ "mcpServers": { name: { command, args, env } | { url, headers } } }), or VS Code's { "servers": … }.
 * A bare { name: {…} } map is accepted too.
 */
export function parseMcpConfig(json: unknown, source: PluginInput['source'] = 'user'): Array<{ name: string; input: PluginInput }> {
  if (!json || typeof json !== 'object') throw new Error('不是有效的 JSON 对象')
  const root = json as Record<string, unknown>
  const map = (root.mcpServers ?? root.servers ?? root) as Record<string, RawServer>
  const out: Array<{ name: string; input: PluginInput }> = []
  for (const [name, raw] of Object.entries(map)) {
    if (!raw || typeof raw !== 'object') continue
    if (typeof raw.url === 'string') {
      out.push({
        name,
        input: { name, transport: 'http', url: raw.url, headers: stringMap(raw.headers), source, description: '', icon: '🔌' }
      })
    } else if (typeof raw.command === 'string') {
      out.push({
        name,
        input: {
          name,
          transport: 'stdio',
          command: raw.command,
          args: strings(raw.args),
          env: stringMap(raw.env),
          cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
          source,
          description: '',
          icon: '🔌'
        }
      })
    }
  }
  if (!out.length) throw new Error('没有找到 MCP 服务器配置（需要 mcpServers 里带 command 或 url 的条目）')
  return out
}

export async function readClaudeDesktopServers(): Promise<Array<{ name: string; input: PluginInput }>> {
  const path = claudeDesktopConfigPath()
  let text: string
  try {
    text = await fs.readFile(path, 'utf8')
  } catch {
    throw new Error(`没找到 Claude Desktop 的配置文件：${path}`)
  }
  return parseMcpConfig(JSON.parse(text), 'claude-desktop')
}
