import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CatalogEntry, PluginInput } from '@shared/types'

/** A small directory of well-known MCP servers, shown in the plugin gallery. */
export const CATALOG: CatalogEntry[] = [
  {
    id: 'filesystem',
    name: '文件系统',
    description: '读写你指定文件夹里的文件、搜索文件。',
    icon: '📁',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem'],
    fields: [{ kind: 'arg', key: 'folder', label: '允许访问的文件夹', placeholder: '~/Documents' }],
    requires: 'Node.js',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem'
  },
  {
    id: 'github',
    name: 'GitHub',
    description: '查仓库、Issue、PR 和代码（GitHub 官方远程 MCP）。',
    icon: '🐙',
    transport: 'http',
    url: 'https://api.githubcopilot.com/mcp/',
    fields: [
      { kind: 'header', key: 'Authorization', label: 'GitHub 个人访问令牌', placeholder: 'github_pat_…', secret: true, prefix: 'Bearer ' }
    ],
    homepage: 'https://github.com/github/github-mcp-server'
  },
  {
    id: 'playwright',
    name: 'Playwright 浏览器',
    description: '在独立的 Chromium 里自动化网页，适合批量抓取和测试。',
    icon: '🎭',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    requires: 'Node.js',
    homepage: 'https://github.com/microsoft/playwright-mcp'
  },
  {
    id: 'memory',
    name: '长期记忆',
    description: '用本地知识图谱记住人、事和偏好，跨对话可用。',
    icon: '🧠',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
    requires: 'Node.js',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory'
  },
  {
    id: 'fetch',
    name: '网页抓取',
    description: '把网页抓成 Markdown，不占用右侧浏览器。',
    icon: '🌐',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    requires: 'uv（brew install uv）',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch'
  },
  {
    id: 'time',
    name: '时间和时区',
    description: '查询当前时间、换算时区。',
    icon: '🕒',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-time'],
    requires: 'uv（brew install uv）',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/time'
  },
  {
    id: 'sequential-thinking',
    name: '分步思考',
    description: '给模型一个把复杂问题拆成步骤的草稿本。',
    icon: '🪜',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
    requires: 'Node.js',
    homepage: 'https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking'
  }
]

const expandHome = (p: string): string => (p.startsWith('~') ? join(homedir(), p.slice(1)) : p)

/** Turn a catalog entry plus the values the user typed into a plugin. */
export function catalogInput(entry: CatalogEntry, values: Record<string, string>): PluginInput {
  const args = [...(entry.args ?? [])]
  const env: Record<string, string> = {}
  const headers: Record<string, string> = {}
  for (const f of entry.fields ?? []) {
    const v = (values[f.key] ?? '').trim()
    if (!v) throw new Error(`请填写「${f.label}」`)
    const value = f.prefix && !v.startsWith(f.prefix) ? `${f.prefix}${v}` : v
    if (f.kind === 'arg') args.push(expandHome(value))
    else if (f.kind === 'env') env[f.key] = value
    else headers[f.key] = value
  }
  return {
    name: entry.name,
    description: entry.description,
    icon: entry.icon,
    transport: entry.transport,
    command: entry.command,
    args,
    url: entry.url,
    env,
    headers,
    source: 'catalog'
  }
}
