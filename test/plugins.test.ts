import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => b.toString().replace(/^enc:/, '')
  }
}))
const { PluginManager, mcpToolName, convertResult, slug } = await import('../src/main/plugins/manager')
const { parseMcpConfig } = await import('../src/main/plugins/importConfig')
const { buildTools } = await import('../src/main/tools/registry')
const { systemPrompt } = await import('../src/main/agent/systemPrompt')

describe('plugin helpers', () => {
  it('names tools mcp__plugin__tool within 64 characters', () => {
    expect(mcpToolName('github', 'create_issue')).toBe('mcp__github__create_issue')
    const long = mcpToolName('a-very-long-plugin-name-indeed', 'and_a_very_long_tool_name_that_goes_on_and_on')
    expect(long.length).toBeLessThanOrEqual(64)
    expect(long).toMatch(/^mcp__/)
    expect(slug('My Files! 文件')).toMatch(/^[a-z0-9_-]+$/)
  })

  it('parses Claude Desktop style configs', () => {
    const r = parseMcpConfig({
      mcpServers: {
        fs: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '~/Documents'], env: { A: '1' } },
        remote: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer x' } }
      }
    })
    expect(r.map((x) => x.name)).toEqual(['fs', 'remote'])
    expect(r[0].input.transport).toBe('stdio')
    expect(r[0].input.env).toEqual({ A: '1' })
    expect(r[1].input.transport).toBe('http')
    expect(() => parseMcpConfig({ nothing: true })).toThrow()
  })

  it('converts MCP results', () => {
    expect(convertResult({ content: [{ type: 'text', text: 'hi' }] })).toEqual([{ type: 'text', text: 'hi' }])
    expect(convertResult({ content: [], structuredContent: { a: 1 } })[0]).toMatchObject({ type: 'text' })
    expect(convertResult({ content: [{ type: 'image', mimeType: 'image/png', data: 'AAA' }] })[0].type).toBe('image')
  })
})

describe('PluginManager with a real stdio MCP server', () => {
  it('connects, lists tools, applies policies and calls tools', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wren-plugins-'))
    const pm = new PluginManager(join(dir, 'plugins.json'))
    await pm.init()
    const fixture = join(__dirname, 'fixtures', 'echo-mcp.mjs')
    const view = await pm.add({ name: 'Echo', transport: 'stdio', command: process.execPath, args: [fixture], cwd: join(__dirname, '..'), env: { SECRET: 'shh' } })
    expect(JSON.stringify(view)).not.toContain('shh')

    for (let i = 0; i < 100 && pm.list()[0].status.state !== 'connected'; i++) await new Promise((r) => setTimeout(r, 100))
    const p = pm.list()[0]
    expect(p.status.state, JSON.stringify(p.status)).toBe('connected')
    expect(p.status.tools.map((t) => t.name).sort()).toEqual(['echo', 'fail', 'write_note'])
    expect(p.status.tools.find((t) => t.name === 'echo')!.policy).toBe('allow')
    expect(p.status.tools.find((t) => t.name === 'write_note')!.policy).toBe('ask')

    const tools = pm.tools()
    const echo = tools.find((t) => t.name === 'mcp__echo__echo')!
    const note = tools.find((t) => t.name === 'mcp__echo__write_note')!
    const confirm = vi.fn(async () => 'once' as const)
    const ctx = { signal: new AbortController().signal, conversationId: 'c1', ensureComputerSession: async () => {}, setActivity: () => {}, confirm }

    expect(await echo.run({ text: 'hello' }, ctx)).toEqual([{ type: 'text', text: 'echo: hello' }])
    expect(confirm).not.toHaveBeenCalled()

    expect(await note.run({ note: 'abc' }, ctx)).toEqual([{ type: 'text', text: 'saved 3 chars' }])
    expect(confirm).toHaveBeenCalledTimes(1)

    const deny = { ...ctx, confirm: async () => 'deny' as const }
    await expect(note.run({ note: 'x' }, deny)).rejects.toThrow(/did not allow/)

    await pm.setToolPolicy(p.id, 'write_note', 'off')
    expect(pm.tools().some((t) => t.name === 'mcp__echo__write_note')).toBe(false)

    const fail = pm.tools().find((t) => t.name === 'mcp__echo__fail')!
    await pm.setToolPolicy(p.id, 'fail', 'allow')
    await expect(fail.run({}, ctx)).rejects.toThrow(/boom/)

    // Switched off for one conversation.
    expect(pm.tools([p.id])).toEqual([])
    await pm.shutdown()
  }, 20000)
})

describe('tools and prompt per conversation', () => {
  const deps = { browser: {} as never, helper: {} as never, capturer: {} as never }
  it('chat mode has no tools', () => {
    expect(buildTools(deps, { mode: 'chat', computerUse: true, disabledPlugins: [] })).toEqual([])
  })
  it('built-in browser can be switched off', () => {
    const on = buildTools(deps, { mode: 'work', computerUse: false, disabledPlugins: [] }).map((t) => t.name)
    const off = buildTools(deps, { mode: 'work', computerUse: false, disabledPlugins: ['builtin:browser'] }).map((t) => t.name)
    expect(on).toContain('browser_snapshot')
    expect(off).not.toContain('browser_snapshot')
    expect(off).toContain('ask_user_confirmation')
  })
  it('prompt explains IM replies and lists plugins', () => {
    const p = systemPrompt({ computerUse: false, platform: 'darwin', plugins: ['GitHub (mcp__github__*)'] })
    expect(p).toContain('```reply')
    expect(p).toContain('im_insert_reply')
    expect(p).toContain('mcp__github__*')
    const chat = systemPrompt({ computerUse: false, platform: 'darwin', mode: 'chat' })
    expect(chat).toContain('no tools')
    expect(chat).not.toContain('browser_snapshot')
  })
})
