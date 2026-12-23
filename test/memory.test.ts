import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConfirmAnswer, Conversation, MemorySettings, Part, Settings } from '../src/shared/types'

vi.mock('electron', () => ({}))
const { MemoryStore, NOTES_FILE, RULES_FILE } = await import('../src/main/memory/store')
const { cleanText, itemsToMarkdown, memoryPrompt, parseItems, sensitiveKind, MAX_ITEMS } = await import('../src/main/memory/format')
const { memoryTools } = await import('../src/main/memory/tools')
const { systemPrompt } = await import('../src/main/agent/systemPrompt')
const { buildTools } = await import('../src/main/tools/registry')
const { AgentRunner } = await import('../src/main/agent/runner')
type Provider = import('../src/main/agent/providers/types').Provider
type TurnInput = import('../src/main/agent/providers/types').TurnInput
type TurnOutput = import('../src/main/agent/providers/types').TurnOutput
type ToolContext = import('../src/main/tools/types').ToolContext

const tmp = (): Promise<string> => mkdtemp(join(tmpdir(), 'wren-mem-'))
let clock = Date.parse('2026-12-23T10:00:00+08:00')
const now = (): number => (clock += 1000)

const ctx = (confirm: (r: unknown) => Promise<ConfirmAnswer> = async () => 'once', conversationId = 'c1'): ToolContext => ({
  signal: new AbortController().signal,
  conversationId,
  ensureComputerSession: async () => {},
  setActivity: () => {},
  confirm
})

describe('memory file format', () => {
  it('round-trips notes through Markdown', () => {
    const items = [
      { id: 'm1a2b3c', text: '回答尽量简短，先给结论', kind: 'preference' as const, source: 'model' as const, createdAt: 1, updatedAt: 2, convId: 'c-1' },
      { id: 'm4d5e6f', text: '在 Anchorage 做 Fiat 团队的技术负责人', kind: 'profile' as const, source: 'user' as const, createdAt: 3, updatedAt: 3 }
    ]
    const md = itemsToMarkdown(items)
    expect(md).toContain('- 回答尽量简短，先给结论 <!-- wren id=m1a2b3c kind=preference src=model at=1 upd=2 conv=c-1 -->')
    expect(parseItems(md)).toEqual(items)
  })

  it('reads hand edits: a bare bullet is a note the user wrote, with a stable id; other lines are skipped', () => {
    const md = ['# 随便写的标题', '', '一段说明文字', '- 周报每周五下午发', '* 用 Go 写后端', '-', '<!-- 注释 -->'].join('\n')
    const items = parseItems(md, 99)
    expect(items.map((i) => i.text)).toEqual(['周报每周五下午发', '用 Go 写后端'])
    expect(items.every((i) => i.source === 'user' && i.kind === 'other' && i.createdAt === 99)).toBe(true)
    expect(parseItems(md, 99)[0].id).toBe(items[0].id)
  })

  it('keeps a note on one line and cannot break the comment', () => {
    expect(cleanText('第一行\n第二行 --> <!-- x')).toBe('第一行 第二行 x')
    expect(cleanText('x'.repeat(900))).toHaveLength(500)
  })

  it('flags secrets but not ordinary notes', () => {
    for (const s of [
      '我的 key 是 sk-ant-api03-abcdefghijklmnop1234',
      '公司邮箱密码：Hunter2!',
      'password = correcthorse',
      '卡号 4111 1111 1111 1111',
      '验证码 482913',
      'token ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      '助记词 apple banana …'
    ])
      expect(sensitiveKind(s), s).not.toBeNull()
    for (const s of [
      '叫我 Rex，用中文回答',
      '我用 1Password 管理密码',
      '手机号尾号 8000，订单号 20261223000012346',
      '仓库在 https://github.com/Alex2017year/wren-desktop/pull/10',
      '每周五下午 4 点前交周报'
    ])
      expect(sensitiveKind(s), s).toBeNull()
  })

  it('builds the prompt block: rules first, newest notes within the budget, a count of the rest', () => {
    expect(memoryPrompt({ rules: '  ', items: [] })).toBe('')
    const items = Array.from({ length: 30 }, (_, i) => ({
      id: `m${i}`,
      text: `第 ${i} 条笔记 ${'很长'.repeat(20)}`,
      kind: i % 2 ? ('preference' as const) : ('project' as const),
      source: 'model' as const,
      createdAt: i,
      updatedAt: i
    }))
    const p = memoryPrompt({ rules: '- 叫我 Rex', items }, 1200)
    expect(p.indexOf('叫我 Rex')).toBeLessThan(p.indexOf('[m29]'))
    expect(p).toContain('[m29]')
    expect(p).not.toContain('[m0]')
    expect(p).toMatch(/\(\d+ older notes are not shown here/)
    expect(p.length).toBeLessThan(1400)
  })
})

describe('MemoryStore', () => {
  it('adds, skips duplicates, updates, removes and clears; rules survive a clear', async () => {
    const dir = await tmp()
    const m = new MemoryStore(() => dir, now)
    const changed = vi.fn()
    m.on('changed', changed)
    const a = await m.add({ text: '回答用中文', kind: 'preference', source: 'model', convId: 'c1' })
    expect(a.duplicate).toBe(false)
    expect((await m.add({ text: ' 回答用中文。 ', source: 'model' })).duplicate).toBe(true)
    await m.add({ text: '在做 Wren 桌面应用', kind: 'project', source: 'user' })
    await m.setRules('- 叫我 Rex')
    const up = await m.update(a.item.id, { text: '回答用中文，先给结论' }, 'user')
    expect(up.source).toBe('user')
    expect(up.updatedAt).toBeGreaterThan(up.createdAt)
    let v = await m.read()
    expect(v.items.map((i) => i.text)).toEqual(['回答用中文，先给结论', '在做 Wren 桌面应用'])
    expect(await m.remove(a.item.id)).toBe(true)
    expect(await m.remove('nope')).toBe(false)
    await m.clear()
    v = await m.read()
    expect(v.items).toEqual([])
    expect(v.rules).toBe('- 叫我 Rex')
    expect(changed).toHaveBeenCalled()
    expect(changed.mock.calls.at(-1)![0].items).toEqual([])
  })

  it('picks up edits made to the files by hand', async () => {
    const dir = await tmp()
    const m = new MemoryStore(() => dir, now)
    const { item } = await m.add({ text: '原来的', source: 'model' })
    const file = join(dir, NOTES_FILE)
    const md = await readFile(file, 'utf8')
    await writeFile(file, md.replace('原来的', '我手改的') + '- 手加的一条\n')
    await writeFile(join(dir, RULES_FILE), '自己写的规则')
    const v = await m.read()
    expect(v.items.map((i) => [i.id === item.id, i.text])).toEqual([
      [true, '我手改的'],
      [false, '手加的一条']
    ])
    expect(v.rules).toBe('自己写的规则')
  })

  it('serializes concurrent writes so none is lost', async () => {
    const m = new MemoryStore(await tmp().then((d) => () => d), now)
    await Promise.all(Array.from({ length: 25 }, (_, i) => m.add({ text: `笔记 ${i}`, source: 'model' })))
    expect((await m.read()).items).toHaveLength(25)
  })

  it('refuses to grow past the limit', async () => {
    const dir = await tmp()
    const items = Array.from({ length: MAX_ITEMS }, (_, i) => ({ id: `m${i}`, text: `n${i}`, kind: 'other' as const, source: 'model' as const, createdAt: 1, updatedAt: 1 }))
    await writeFile(join(dir, NOTES_FILE), itemsToMarkdown(items))
    const m = new MemoryStore(() => dir, now)
    await expect(m.add({ text: 'one more', source: 'model' })).rejects.toThrow(/full/)
  })
})

describe('memory_write tool', () => {
  const setup = async (s: Partial<MemorySettings> = {}) => {
    const dir = await tmp()
    const store = new MemoryStore(() => dir, now)
    const settings: MemorySettings = { enabled: true, autoSave: true, ...s }
    const [tool] = memoryTools(store, () => settings)
    const run = (input: unknown, c = ctx()) => tool.run(tool.schema.parse(input), c)
    return { store, settings, tool, run }
  }

  it('adds, updates and deletes by id', async () => {
    const { store, run } = await setup()
    const out = await run({ action: 'add', text: '喜欢先看图再看字', kind: 'preference' })
    const id = /Saved as (\w+)/.exec((out[0] as { text: string }).text)![1]
    expect((await store.read()).items[0]).toMatchObject({ id, kind: 'preference', source: 'model', convId: 'c1' })
    await run({ action: 'update', id, text: '视觉学习者：图和动画优先' })
    expect((await store.read()).items[0].text).toBe('视觉学习者：图和动画优先')
    await run({ action: 'delete', id })
    expect((await store.read()).items).toEqual([])
    await expect(run({ action: 'delete', id })).rejects.toThrow(/No note/)
    await expect(run({ action: 'update' })).rejects.toThrow(/needs the note id/)
  })

  it('never saves secrets', async () => {
    const { store, run } = await setup()
    await expect(run({ action: 'add', text: 'GitHub token ghp_abcdefghijklmnopqrstuvwxyz0123456789', kind: 'other' })).rejects.toThrow(/access token/)
    expect((await store.read()).items).toEqual([])
  })

  it('does nothing while memory is off', async () => {
    const { store, run } = await setup({ enabled: false })
    await expect(run({ action: 'add', text: '随便', kind: 'other' })).rejects.toThrow(/turned off/)
    expect((await store.read()).items).toEqual([])
  })

  it('asks first when auto-save is off; "always" lasts for that conversation only', async () => {
    const { store, run } = await setup({ autoSave: false })
    const deny = vi.fn(async () => 'deny' as const)
    await expect(run({ action: 'add', text: '不要记', kind: 'other' }, ctx(deny))).rejects.toThrow(/declined/)
    expect(deny).toHaveBeenCalledWith(expect.objectContaining({ title: 'Wren 想记下这条', allowAlways: true }))
    expect((await store.read()).items).toEqual([])

    const always = vi.fn(async () => 'always' as const)
    await run({ action: 'add', text: '第一条', kind: 'other' }, ctx(always))
    await run({ action: 'add', text: '第二条', kind: 'other' }, ctx(always))
    expect(always).toHaveBeenCalledTimes(1)
    const other = vi.fn(async () => 'once' as const)
    await run({ action: 'add', text: '别的对话', kind: 'other' }, ctx(other, 'c2'))
    expect(other).toHaveBeenCalledTimes(1)
    expect((await store.read()).items).toHaveLength(3)
  })

  it('is offered in work mode while memory is on, never in chat mode', async () => {
    const { tool } = await setup()
    let on = true
    const deps = { browser: {} as never, helper: {} as never, capturer: {} as never, memory: { tools: [tool], enabled: () => on } }
    const names = (c: Partial<Conversation>) => buildTools(deps, { mode: 'work', computerUse: false, disabledPlugins: ['builtin:browser'], ...c }).map((t) => t.name)
    expect(names({})).toContain('memory_write')
    expect(names({ mode: 'chat' })).toEqual([])
    on = false
    expect(names({})).not.toContain('memory_write')
  })
})

describe('system prompt with memory', () => {
  it('puts the block in work and chat mode, and the save instructions only where memory_write is offered', () => {
    const block = '## Rules the user wrote\n- 叫我 Rex'
    const work = systemPrompt({ computerUse: false, platform: 'darwin', memory: block, memoryWrite: true })
    expect(work).toContain('<memory>')
    expect(work).toContain('叫我 Rex')
    expect(work).toContain('memory_write')
    const chat = systemPrompt({ computerUse: false, platform: 'darwin', mode: 'chat', memory: block })
    expect(chat).toContain('叫我 Rex')
    expect(chat).not.toContain('memory_write')
    const none = systemPrompt({ computerUse: false, platform: 'darwin' })
    expect(none).not.toContain('<memory>')
    expect(none).not.toContain('memory_write')
  })
})

describe('memory across conversations (runner + store + tool + prompt)', () => {
  it('a note saved in one conversation is in the next conversation\'s system prompt', async () => {
    const dir = await tmp()
    const store = new MemoryStore(() => dir, now)
    const settings = { maxSteps: 10, memory: { enabled: true, autoSave: true } } as Settings
    const tools = memoryTools(store, () => settings.memory)
    const convs = new Map<string, Conversation>()
    const mk = (id: string): Conversation => ({ id, title: '新对话', createdAt: 0, updatedAt: 0, messages: [], computerUse: false, mode: 'work' })
    convs.set('a', mk('a'))
    convs.set('b', mk('b'))
    const systems: string[] = []
    const script: Array<(i: TurnInput) => TurnOutput> = [
      () => ({ parts: [{ type: 'tool_call', id: 't1', name: 'memory_write', input: { action: 'add', text: '叫我 Rex，回答用中文', kind: 'preference' } }], stopReason: 'tool_use', meta: {} }),
      () => ({ parts: [{ type: 'text', text: '记下了' }], stopReason: 'end_turn', meta: {} }),
      () => ({ parts: [{ type: 'text', text: '好的 Rex' }], stopReason: 'end_turn', meta: {} })
    ]
    let i = 0
    const provider: Provider = {
      kind: 'anthropic',
      model: 'test',
      computerForm: 'toolset',
      runTurn: async (input) => {
        systems.push(input.system)
        return script[i++](input)
      }
    }
    const runner = new AgentRunner({
      store: { getConversation: async (id) => convs.get(id), saveConversation: async () => {}, getSettings: () => settings },
      provider: () => provider,
      tools: () => tools,
      computer: { beginTurn: () => {}, ensure: async () => {}, run: async () => [], setActivity: () => {}, endTurn: () => {} },
      emit: () => {},
      system: async (conv) => systemPrompt({ computerUse: false, platform: 'linux', memory: memoryPrompt(await store.read()), memoryWrite: conv.mode !== 'chat' })
    })
    const user = (t: string): Part[] => [{ type: 'text', text: t }]
    await runner.send('a', user('以后叫我 Rex，用中文回答'))
    expect(systems[0]).not.toContain('<memory>')
    const result = convs.get('a')!.messages.flatMap((m) => m.parts).find((p) => p.type === 'tool_result')
    expect(result).toMatchObject({ name: 'memory_write' })
    expect((result as { isError?: boolean }).isError).toBeUndefined()

    await runner.send('b', user('你好'))
    expect(systems[2]).toContain('<memory>')
    expect(systems[2]).toMatch(/\[m[0-9a-f]{6}\] \(偏好, 2026-12-23\) 叫我 Rex，回答用中文/)
  })
})

