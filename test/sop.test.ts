import { describe, expect, it, beforeEach } from 'vitest'
import { access, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Conversation, ConversationSummary, DeckAnalysis, GroundedDraft, SopDraftEdit } from '../src/shared/types'
import type { Provider, TurnInput } from '../src/main/agent/providers/types'
import { WorkLog, deckSnapshot, draftSnapshot, type WorkEvent } from '../src/main/sop/worklog'
import { buildRecord } from '../src/main/sop/record'
import { checkItem, parseSop } from '../src/main/sop/prompt'
import { SopLibrary, parseMarkdown } from '../src/main/sop/library'
import { SopService, deckRecipes } from '../src/main/sop/service'
import { coverage, similarity } from '../src/main/sop/match'
import { DeckService } from '../src/main/deck/service'

const FIX = join(__dirname, 'fixtures/deck')

function memStore(): { data?: Record<string, WorkEvent[]>; read: () => Promise<Record<string, WorkEvent[]> | undefined>; write: (d: Record<string, WorkEvent[]>) => Promise<void> } {
  const s = {
    data: undefined as Record<string, WorkEvent[]> | undefined,
    read: async () => s.data,
    write: async (d: Record<string, WorkEvent[]>) => {
      s.data = d
    }
  }
  return s
}

function provider(reply: string, seen: TurnInput[] = []): () => Provider {
  return () =>
    ({
      id: 'fake',
      async runTurn(input: TurnInput) {
        seen.push(input)
        return { parts: [{ type: 'text', text: reply }], stopReason: 'end_turn' }
      }
    }) as unknown as Provider

}

const T0 = Date.parse('2026-12-16T10:00:00+08:00')

function conv(id: string, title: string, first: string, extra = true): Conversation {
  return {
    id,
    title,
    createdAt: T0,
    updatedAt: T0 + 9000,
    computerUse: false,
    messages: [
      { id: `${id}-1`, role: 'user', createdAt: T0, parts: [{ type: 'text', text: first }] },
      ...(extra
        ? ([
            {
              id: `${id}-2`,
              role: 'assistant',
              createdAt: T0 + 1000,
              parts: [
                { type: 'tool_call', id: 'tc1', name: 'browser_navigate', input: { url: 'https://example.com/report' } },
                { type: 'thinking', text: 'secret reasoning' }
              ]
            },
            { id: `${id}-3`, role: 'user', createdAt: T0 + 2000, parts: [{ type: 'tool_result', toolCallId: 'tc1', name: 'browser_navigate', content: [{ type: 'text', text: '页面标题：周报后台' }] }] },
            { id: `${id}-4`, role: 'assistant', createdAt: T0 + 3000, parts: [{ type: 'text', text: '已经打开周报后台，导出了上周 7 天的数据。' }] }
          ] as Conversation['messages'])
        : [])
    ]
  }
}

function fakeDeck(): DeckAnalysis {
  const slot = (label: string, oldText: string, newText: string, formula: string | null, formulaFrom: 'auto' | 'user' | 'text' | null, kept = false) => ({
    id: label,
    kind: 'number' as const,
    label,
    context: label,
    oldText,
    formula,
    formulaFrom,
    why: '',
    newText,
    newValue: null,
    oldValue: null,
    sources: [],
    status: 'changed' as const,
    issues: [],
    kept
  })
  return {
    id: 'deck-1',
    pptx: '/x/weekly.pptx',
    pptxName: 'weekly.pptx',
    slides: [],
    slideIndex: 3,
    slideTitle: '2. 变现效率',
    data: [{ path: '/x/d.csv', name: 'd.csv', rows: 30, columns: ['Date', 'Total_Revenue', 'IAP_Revenue'], dateColumn: 'Date', from: '2023-01-01', to: '2023-01-30', daily: true, removed: false }],
    period: { from: '2023-01-24', to: '2023-01-30', prevFrom: '2023-01-17', prevTo: '2023-01-23' },
    slots: [
      slot('周总收入', '$32,118', '$43,179', 'sum(Total_Revenue)', 'auto'),
      slot('内购收入', '$21,005', '$29,840', 'sum(IAP_Revenue)', 'user'),
      slot('目标完成率', '92%', '95%', null, 'text'),
      slot('年度目标', '$2M', '$2M', null, null, true)
    ],
    issues: [],
    ok: true,
    changed: 3,
    usedModel: false,
    ms: 5
  }
}

function fakeGrounded(): GroundedDraft {
  return {
    id: 'g-1',
    target: { tabId: 't', app: 'Slack', chatTitle: 'Acme 客户群', lastKeys: [] },
    draft: '退款 7 天内到账。',
    claims: [],
    missing: [],
    conflicts: [],
    sources: [{ id: 'S1', kind: 'file', label: 'policy.md', excerpt: '退款在 7 个工作日内原路退回' }],
    folders: [],
    gate: { ok: true, issues: [] },
    createdAt: T0,
    ms: 1,
    removedSources: [],
    followUpOnly: false
  }
}

describe('work log', () => {
  it('keeps the latest state of each piece of work per conversation, and forgets on request', async () => {
    const store = memStore()
    const log = new WorkLog(store)
    await log.init()
    log.record(null, { kind: 'deck', key: 'k', at: 1, deck: deckSnapshot(fakeDeck()) })
    expect(log.events('c1')).toEqual([])
    log.record('c1', { kind: 'deck', key: 'deck-1', at: 1, deck: deckSnapshot(fakeDeck()) })
    log.record('c1', { kind: 'deck', key: 'deck-1', at: 2, deck: { ...deckSnapshot(fakeDeck()), written: 'weekly-更新到2023-01-30.pptx' } })
    log.record('c1', { kind: 'draft', key: 'g-1', at: 3, draft: draftSnapshot(fakeGrounded(), { instruction: '回答退款时间' }) })
    expect(log.events('c1').map((e) => e.key)).toEqual(['deck-1', 'g-1'])
    expect(log.owner('g-1')).toBe('c1')
    log.patch('c1', 'g-1', (ev) => {
      if (ev.kind === 'draft') ev.draft.inserted = '退款 7 个工作日内到账。'
    })
    await log.flush()
    const again = new WorkLog(store)
    await again.init()
    const d = again.events('c1').find((e) => e.kind === 'draft')!
    expect(d.kind === 'draft' && d.draft.inserted).toBe('退款 7 个工作日内到账。')
    again.forget('c1')
    expect(again.events('c1')).toEqual([])
  })
})

describe('record', () => {
  it('numbers the chat, tool steps, PPT update and draft in time order, with the user’s own changes', () => {
    const events: WorkEvent[] = [
      { kind: 'deck', key: 'deck-1', at: T0 + 4000, deck: { ...deckSnapshot(fakeDeck()), written: 'weekly-更新到2023-01-30.pptx' } },
      { kind: 'draft', key: 'g-1', at: T0 + 5000, draft: { ...draftSnapshot(fakeGrounded(), { rejected: [{ claim: '当天到账', note: '没有这个承诺' }] }), inserted: '退款 7 个工作日内到账。' } }
    ]
    const rec = buildRecord(conv('c1', '周报', '帮我更新周报的变现效率页'), events)
    expect(rec[0]).toMatchObject({ id: 'R1', kind: 'user', text: '帮我更新周报的变现效率页' })
    expect(rec[1]).toMatchObject({ kind: 'tool', label: '工具 · browser_navigate' })
    expect(rec[1].text).toContain('url=https://example.com/report')
    expect(rec[1].text).toContain('结果：页面标题：周报后台')
    expect(rec.some((r) => r.text.includes('secret reasoning'))).toBe(false)
    const texts = rec.map((r) => `${r.kind}|${r.label}|${r.text}`)
    expect(texts.some((t) => t.startsWith('edit|你改了公式 · 内购收入') && t.includes('sum(IAP_Revenue)'))).toBe(true)
    expect(texts.some((t) => t.startsWith('edit|你手填 · 目标完成率') && t.includes('95%'))).toBe(true)
    expect(texts.some((t) => t.startsWith('edit|你保留原值 · 年度目标'))).toBe(true)
    expect(texts.some((t) => t.startsWith('edit|你退回了一句') && t.includes('没有这个承诺'))).toBe(true)
    expect(texts.some((t) => t.startsWith('edit|你改过再插入') && t.includes('7 个工作日'))).toBe(true)
    expect(rec.map((r) => r.id)).toEqual(rec.map((_, i) => `R${i + 1}`))
  })

  it('keeps the start and the end when a conversation is too long', () => {
    const c = conv('c2', '长', '开始')
    for (let i = 0; i < 400; i++) c.messages.push({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', createdAt: T0 + 10000 + i, parts: [{ type: 'text', text: `第 ${i} 条 ${'很长的内容'.repeat(80)}` }] })
    const rec = buildRecord(c, [])
    expect(rec.reduce((n, r) => n + r.text.length, 0)).toBeLessThan(34000)
    expect(rec[0].text).toBe('开始')
    expect(rec.some((r) => r.label === '省略')).toBe(true)
    expect(rec[rec.length - 1].text).toContain('第 399 条')
  })
})

describe('checks', () => {
  const record = [
    { id: 'R1', kind: 'user' as const, label: '你', text: '每周一更新周报，周期 7 天' },
    { id: 'R2', kind: 'edit' as const, label: '你改了公式', text: '内购收入用 sum(IAP_Revenue)' }
  ]
  it('passes an item that cites the record and whose numbers are there', () => {
    expect(checkItem({ text: '按 7 天周期取数', refs: ['R1'] }, record).status).toBe('ok')
  })
  it('flags an item with no source, a source that is not in the record, or a number not in its source', () => {
    expect(checkItem({ text: '导出数据', refs: [] }, record).issues).toEqual(['没有标出处'])
    expect(checkItem({ text: '导出数据', refs: ['R9'] }, record).issues[0]).toContain('R9')
    expect(checkItem({ text: '按 14 天周期取数', refs: ['R1'] }, record).issues[0]).toContain('14')
  })
  it('lets the user’s own wording through', () => {
    expect(checkItem({ text: '记得抄送老板 3 份', refs: [], mine: true }, record).status).toBe('ok')
  })
  it('reads the model’s JSON and drops refs that are not R ids', () => {
    const p = parseSop('好的：{"title":"周报更新","goal":"g","triggers":["更新周报"],"steps":[{"text":"取数","refs":["r1","S2","R1"]}]}')
    expect(p.steps[0].refs).toEqual(['R1'])
    expect(() => parseSop('{"title":"x"}')).toThrow()
  })
})

describe('SopService', () => {
  let dir = ''
  let lib: SopLibrary
  let log: WorkLog
  const convs: Record<string, Conversation> = {}
  const port = {
    get: async (id: string) => convs[id],
    list: async (): Promise<ConversationSummary[]> => Object.values(convs).map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt }))
  }
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'wren-sop-'))
    lib = new SopLibrary(() => join(dir, 'SOP'))
    log = new WorkLog(memStore())
    await log.init()
    for (const k of Object.keys(convs)) delete convs[k]
    convs.c1 = conv('c1', '更新周报变现效率页', '帮我更新周报的变现效率页，数据在后台')
    convs.c2 = conv('c2', '上周的周报', '帮我更新一下周报的变现效率页')
    convs.c3 = conv('c3', '订机票', '帮我订下周去上海的机票')
    log.record('c1', { kind: 'deck', key: 'deck-1', at: T0 + 4000, deck: deckSnapshot(fakeDeck()) })
  })

  const reply = JSON.stringify({
    title: '周报变现效率页更新',
    goal: '每周用后台数据更新变现效率页',
    triggers: ['更新周报', '变现效率页'],
    inputs: [{ text: '后台导出的 7 天数据', refs: ['R3'] }],
    steps: [
      { text: '打开周报后台导出数据', refs: ['R2'] },
      { text: '内购收入用 sum(IAP_Revenue)', refs: ['R6'] }
    ],
    checks: [{ text: '目标完成率要手动核对 30 天', refs: ['R7'] }],
    pitfalls: [{ text: '不要改原文件', refs: ['R42'] }]
  })

  it('drafts a SOP from one conversation only, checks every item, and saves Markdown only when it passes', async () => {
    const seen: TurnInput[] = []
    const svc = new SopService({ provider: provider(reply, seen), worklog: log, library: lib, conversations: port })
    const d = await svc.summarize('c1', '写给新同事')
    const sent = JSON.stringify(seen[0].history)
    expect(sent).toContain('帮我更新周报的变现效率页')
    expect(sent).toContain('写给新同事')
    expect(sent).not.toContain('订下周去上海') // other conversations are never sent
    expect(seen[0].tools).toEqual([])
    expect(d.record.find((r) => r.id === 'R6')!.text).toContain('sum(IAP_Revenue)')
    // R42 does not exist, and "30 天" is not in R7.
    expect(d.gate.ok).toBe(false)
    expect(d.pitfalls[0].status).toBe('unsupported')
    expect(d.checks[0].issues.join()).toContain('30')
    expect(d.deck).toEqual([{ slideTitle: '2. 变现效率', pptxName: 'weekly.pptx', formulas: [{ label: '周总收入', formula: 'sum(Total_Revenue)' }, { label: '内购收入', formula: 'sum(IAP_Revenue)' }], kept: ['年度目标'] }])

    const edit: SopDraftEdit = { title: d.title, goal: d.goal, triggers: d.triggers, inputs: d.inputs, steps: d.steps, checks: d.checks, pitfalls: d.pitfalls, deck: d.deck }
    await expect(svc.save(d.id, edit)).rejects.toThrow(/没过检查/)

    // The user rewrites the check in their own words and drops the pitfall.
    const fixed = svc.recheck(d.id, { ...edit, checks: [{ ...d.checks[0], text: '目标完成率要手动核对', mine: true }], pitfalls: [] })
    expect(fixed.gate.ok).toBe(true)
    // A recipe can only be narrowed, never invented.
    const sneaky = svc.recheck(d.id, { ...edit, checks: fixed.checks, pitfalls: [], deck: [...d.deck, { slideTitle: '别的页', pptxName: 'x.pptx', formulas: [{ label: 'a', formula: 'sum(x)' }], kept: [] }] })
    expect(sneaky.deck.map((r) => r.slideTitle)).toEqual(['2. 变现效率'])

    const e = await svc.save(d.id, { ...edit, checks: fixed.checks, pitfalls: [] })
    expect(e.name).toBe('周报变现效率页更新.md')
    const md = await readFile(e.file, 'utf8')
    expect(md).toContain('# 周报变现效率页更新')
    expect(md).toContain('1. 打开周报后台导出数据 （出处 R2）')
    expect(md).toContain('- [ ] 目标完成率要手动核对 （你写的）')
    expect(md).toContain('## 出处')
    expect(md).toContain('```wren-deck')
    const list = await lib.list()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ title: '周报变现效率页更新', triggers: ['更新周报', '变现效率页'], steps: 2 })
    expect(list[0].deck[0].formulas).toHaveLength(2)
  })

  it('offers a saved SOP when what is typed matches its title or trigger, and not otherwise', async () => {
    const svc = new SopService({ provider: provider(reply), worklog: log, library: lib, conversations: port })
    const d = await svc.summarize('c1')
    await svc.save(d.id, { title: d.title, goal: d.goal, triggers: d.triggers, inputs: d.inputs, steps: d.steps, checks: [], pitfalls: [], deck: d.deck })
    expect((await lib.match('今天要更新周报了'))[0]?.entry.title).toBe('周报变现效率页更新')
    expect(await lib.match('帮我订机票')).toEqual([])
    expect(await lib.match('周')).toEqual([])
  })

  it('suggests saving a SOP the second time a similar task comes up, until one exists', async () => {
    const svc = new SopService({ provider: provider(reply), worklog: log, library: lib, conversations: port })
    expect(await svc.similar('c2')).toEqual({ convId: 'c1', title: '更新周报变现效率页' })
    expect(await svc.similar('c3')).toBeNull()
    const d = await svc.summarize('c1')
    await svc.save(d.id, { title: d.title, goal: d.goal, triggers: d.triggers, inputs: d.inputs, steps: d.steps, checks: [], pitfalls: [], deck: [] })
    expect(await svc.similar('c2')).toBeNull()
  })

  it('refuses a conversation with nothing to summarize', async () => {
    convs.c4 = conv('c4', '空', '你好', false)
    const svc = new SopService({ provider: provider(reply), worklog: log, library: lib, conversations: port })
    await expect(svc.summarize('c4')).rejects.toThrow(/还没有可以总结/)
  })
})

describe('library files', () => {
  it('reads a hand-edited file without front matter', () => {
    const p = parseMarkdown('# 报销流程\n\n## 步骤\n\n1. 拍发票\n2. 填单\n\n## 坑\n\n- 别漏日期\n', '报销.md')
    expect(p).toMatchObject({ title: '报销流程', steps: 2, triggers: [], deck: [] })
  })
  it('only deletes files inside the SOP folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wren-sop-'))
    const lib = new SopLibrary(() => dir)
    await writeFile(join(dir, 'a.md'), '---\nid: abc\ntitle: "A"\n---\n# A\n')
    const [e] = await lib.list()
    expect(await lib.remove(e.id)).toBe(true)
    await expect(access(join(dir, 'a.md'))).rejects.toThrow()
  })
})

describe('matching', () => {
  it('compares meaning words, not single characters', () => {
    expect(coverage('更新周报', '今天要更新周报')).toBe(1)
    expect(coverage('更新周报', '周末更新一下')).toBeLessThan(0.6)
    expect(similarity('帮我更新周报的变现效率页', '帮我更新一下周报的变现效率页')).toBeGreaterThan(0.6)
    expect(similarity('帮我更新周报的变现效率页', '帮我订下周去上海的机票')).toBeLessThan(0.2)
  })
})

describe('PPT update with a saved SOP', () => {
  const fs = {
    read: (p: string) => readFile(p),
    write: (p: string, d: Buffer) => writeFile(p, d),
    exists: (p: string) =>
      access(p).then(
        () => true,
        () => false
      )
  }
  it('uses the SOP’s formulas for that slide before the rules, and skips ones the data can’t support', async () => {
    const recipes = async () => [
      {
        title: '周报变现效率页更新',
        recipe: {
          slideTitle: '2.变现效率',
          pptxName: 'weekly-report.pptx',
          formulas: [
            { label: '周总收入', formula: 'sum(IAP_Revenue)' },
            { label: '日均 DAU', formula: 'avg(No_Such_Column)' }
          ],
          kept: ['ARPDAU']
        }
      }
    ]
    const plain = await new DeckService({ fs }).analyze({ pptx: join(FIX, 'weekly-report.pptx'), data: [join(FIX, 'daily_metrics.csv')] })
    const a = await new DeckService({ fs, recipes }).analyze({ pptx: join(FIX, 'weekly-report.pptx'), data: [join(FIX, 'daily_metrics.csv')] })
    const get = (x: DeckAnalysis, l: string) => x.slots.find((s) => s.label === l)!
    expect(a.sop).toEqual({ title: '周报变现效率页更新', applied: 2 })
    expect(get(a, '周总收入')).toMatchObject({ formula: 'sum(IAP_Revenue)', formulaFrom: 'sop' })
    expect(get(a, '周总收入').newText).not.toBe(get(plain, '周总收入').newText)
    expect(get(a, '日均 DAU').formulaFrom).toBe('auto')
    expect(get(a, 'ARPDAU')).toMatchObject({ kept: true, status: 'kept' })
    // A different slide title gets nothing from this SOP.
    const other = await new DeckService({ fs, recipes: async () => [{ ...(await recipes())[0], recipe: { ...(await recipes())[0].recipe, slideTitle: '1. 用户规模' } }] }).analyze({
      pptx: join(FIX, 'weekly-report.pptx'),
      data: [join(FIX, 'daily_metrics.csv')]
    })
    expect(other.sop).toBeUndefined()
  })

  it('turns a PPT update into a recipe of the formulas the user settled on', () => {
    const r = deckRecipes([{ kind: 'deck', key: 'd', at: 1, deck: deckSnapshot(fakeDeck()) }])
    expect(r[0].formulas.map((f) => f.label)).toEqual(['周总收入', '内购收入'])
    expect(r[0].kept).toEqual(['年度目标'])
  })
})
