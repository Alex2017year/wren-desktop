import { describe, expect, it, vi } from 'vitest'
import { crc32, deflateRawSync } from 'node:zlib'
import type { GroundedSource, ImMessage, ImSnapshot, KnowledgeHit } from '@shared/types'

vi.mock('electron', () => ({}))

import { Bm25, chunkText, tokenize } from '../src/main/knowledge/chunk'
import { docxText, extractText, htmlText } from '../src/main/knowledge/extract'
import { figures, isQuestion, runGate, gateEdited } from '../src/main/grounded/gate'
import { buildSources, parseDraft, userPrompt } from '../src/main/grounded/prompt'
import { checkTarget, targetOf } from '../src/main/grounded/target'
import { GroundedMetrics, compareSent } from '../src/main/grounded/metrics'
import { GroundedService, InsertBlocked, type ImPort } from '../src/main/grounded/service'
import type { Provider, TurnInput } from '../src/main/agent/providers/types'

// ---------- helpers ----------

function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content, 'utf8')
    const data = deflateRawSync(raw)
    const n = Buffer.from(name, 'utf8')
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(n.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(n.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, n, data)
    centrals.push(central, n)
    offset += 30 + n.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

const msg = (sender: string, text: string, direction: ImMessage['direction'] = 'in', time?: string): ImMessage => ({ sender, text, direction, time })

function snap(chatTitle: string, messages: ImMessage[], tabId = 't1'): ImSnapshot {
  return { tabId, extensionId: 'slack', app: 'Slack', url: 'https://app.slack.com/client/T1/C1', chatTitle, messages, inputFound: true, capturedAt: 0 }
}

const file = (id: string, excerpt: string, label = 'policy.md'): GroundedSource => ({ id, kind: 'file', label, excerpt, file: `/k/${label}`, relPath: label, folderName: 'k', lineStart: 1, lineEnd: 3 })
const chat = (id: string, excerpt: string): GroundedSource => ({ id, kind: 'chat', label: 'Maya', excerpt, direction: 'in' })

class FakeIm implements ImPort {
  current: ImSnapshot
  input = ''
  inserts: { text: string; replace?: boolean }[] = []
  constructor(s: ImSnapshot) {
    this.current = s
  }
  async snapshot(): Promise<ImSnapshot | null> {
    return structuredClone(this.current)
  }
  async inputText(): Promise<string> {
    return this.input
  }
  async insert(text: string, opts: { tabId?: string; replace?: boolean }): Promise<{ tabId: string; chatTitle: string }> {
    this.inserts.push({ text, replace: opts.replace })
    this.input = opts.replace ? text.replace(/^\n/, '') : `${this.input}${text}`
    return { tabId: this.current.tabId, chatTitle: this.current.chatTitle }
  }
  activeTabId(): string {
    return this.current.tabId
  }
}

function fakeProvider(answers: string[], seen: TurnInput[] = []): () => Provider {
  return () => ({
    kind: 'anthropic',
    model: 'test',
    computerForm: 'single',
    async runTurn(input: TurnInput) {
      seen.push(input)
      const text = answers.shift() ?? answers.at(-1) ?? '{}'
      return { parts: [{ type: 'text', text }], stopReason: 'end_turn', meta: {} as never }
    }
  })
}

const REFUND_HITS: KnowledgeHit[] = [
  { folderId: 'f', folderName: '客服资料', file: '/k/退款.md', relPath: '退款.md', heading: '退款政策', lineStart: 3, lineEnd: 4, text: '签收后 7 天内可以无理由退款，运费由买家承担。', score: 3 },
  { folderId: 'f', folderName: '客服资料', file: '/k/2026新版.md', relPath: '2026新版.md', heading: '退款', lineStart: 1, lineEnd: 2, text: '新版政策：签收后 15 天内可以无理由退款。', score: 2 }
]

function service(im: FakeIm, answers: string[], hits = REFUND_HITS, seen: TurnInput[] = []) {
  return new GroundedService({
    im,
    knowledge: { search: async () => hits, enabled: () => [{ name: '客服资料' }] },
    provider: fakeProvider(answers, seen),
    metrics: new GroundedMetrics()
  })
}

// ---------- knowledge ----------

describe('knowledge sources', () => {
  it('chunks by headings and keeps line numbers', () => {
    const p = chunkText('# 退款\n\n签收后 7 天内可退款。\n\n# 发货\n\n下单后 48 小时内发货。\n')
    expect(p).toEqual([
      { heading: '退款', lineStart: 3, lineEnd: 3, text: '签收后 7 天内可退款。' },
      { heading: '发货', lineStart: 7, lineEnd: 7, text: '下单后 48 小时内发货。' }
    ])
  })

  it('cuts a long paragraph into pieces', () => {
    const long = Array.from({ length: 30 }, (_, i) => `第 ${i} 行，这里是一些比较长的说明文字。`).join('\n')
    const p = chunkText(long, 200)
    expect(p.length).toBeGreaterThan(2)
    expect(p.every((x) => x.text.length <= 220)).toBe(true)
    expect(p[0].lineStart).toBe(1)
    expect(p.at(-1)!.lineEnd).toBe(30)
  })

  it('tokenizes Chinese into characters and pairs', () => {
    expect(tokenize('退款政策 Refund-Policy v2')).toEqual(['退', '退款', '款', '款政', '政', '政策', '策', 'refund-policy', 'v2'])
  })

  it('finds the passage about the question', () => {
    const idx = new Bm25([
      { item: 'ship', text: '下单后 48 小时内发货，偏远地区 72 小时。' },
      { item: 'refund', text: '签收后 7 天内可以无理由退款。' },
      { item: 'invoice', text: '发票在订单完成后开具。' }
    ])
    expect(idx.search('我想退款，还能退吗')[0].item).toBe('refund')
    expect(idx.search('什么时候发货')[0].item).toBe('ship')
    expect(idx.search('xyz')).toEqual([])
  })

  it('reads Word files with headings', () => {
    const doc = `<?xml version="1.0"?><w:document><w:body>
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>退款政策</w:t></w:r></w:p>
      <w:p><w:r><w:t xml:space="preserve">签收后 7 天内</w:t></w:r><w:r><w:t>可以退款 &amp; 换货。</w:t></w:r></w:p>
    </w:body></w:document>`
    const buf = zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': doc })
    expect(docxText(buf)).toBe('# 退款政策\n\n签收后 7 天内可以退款 & 换货。')
    expect(extractText('/a/政策.docx', buf)).toContain('# 退款政策')
  })

  it('turns HTML into text and refuses PDF with a reason', () => {
    expect(htmlText('<h2>发货</h2><p>48 小时&nbsp;内</p><script>x()</script>')).toBe('## 发货\n48 小时 内')
    expect(() => extractText('/a/b.pdf', Buffer.from('%PDF'))).toThrow('PDF')
  })
})

// ---------- rules ----------

describe('rule gate', () => {
  it('finds figures, full-width and with commas', () => {
    expect(figures('总价 ￥1,299.00，１５天内')).toEqual(['1299', '15'])
    expect(isQuestion('能告诉我订单号吗？')).toBe(true)
    expect(isQuestion('可以退款。')).toBe(false)
  })

  it('passes a cited draft', () => {
    const r = runGate({
      draft: '可以的，签收后 7 天内都能无理由退款。',
      claims: [{ text: '签收后 7 天内都能无理由退款', sources: ['S1'] }],
      missing: [],
      conflicts: [],
      sources: [chat('C1', '买了不合适能退吗'), file('S1', '签收后 7 天内可以无理由退款。')],
      removed: []
    })
    expect(r.ok).toBe(true)
    expect(r.claims[0].status).toBe('ok')
  })

  it('blocks price, refund or dates backed only by the chat', () => {
    const r = runGate({
      draft: '好的，按你说的 199 元给你。',
      claims: [{ text: '按你说的 199 元给你', sources: ['C1'] }],
      missing: [],
      conflicts: [],
      sources: [chat('C1', '上次你们说 199 元')],
      removed: []
    })
    expect(r.ok).toBe(false)
    expect(r.issues.some((x) => x.rule === 'authority' && x.level === 'block')).toBe(true)
    expect(r.claims[0].status).toBe('blocked')
  })

  it('blocks a number no source has', () => {
    const r = runGate({
      draft: '我们 3 天内发货。',
      claims: [{ text: '我们 3 天内发货', sources: ['S1'] }],
      missing: [],
      conflicts: [],
      sources: [file('S1', '下单后 48 小时内发货。')],
      removed: []
    })
    expect(r.issues.find((x) => x.rule === 'figure')?.text).toContain('3')
    expect(r.ok).toBe(false)
  })

  it('treats a claim on a removed source as unsupported', () => {
    const r = runGate({
      draft: '下单后 48 小时内发货。',
      claims: [{ text: '下单后 48 小时内发货', sources: ['S1'] }],
      missing: [],
      conflicts: [],
      sources: [file('S1', '下单后 48 小时内发货。')],
      removed: ['S1']
    })
    expect(r.claims[0].issues).toContain('依据的来源已被摘除')
    expect(r.ok).toBe(false)
  })

  it('lets a follow-up question through and only warns about missing facts', () => {
    const r = runGate({
      draft: '方便发一下订单号吗？我查一下发货时间。',
      claims: [],
      missing: [{ what: '订单号', ask: '方便发一下订单号吗？' }],
      conflicts: [],
      sources: [chat('C1', '我的货什么时候到')],
      removed: []
    })
    expect(r.ok).toBe(true)
    expect(r.issues).toEqual([{ rule: 'missing', level: 'warn', text: '缺 1 项信息，草稿应该先问清楚' }])
  })

  it('tells a promise from a mention', async () => {
    const { authorityTopics } = await import('../src/main/grounded/gate')
    expect(authorityTopics('我查一下发货时间')).toEqual([])
    expect(authorityTopics('我帮你问一下退款进度')).toEqual([])
    expect(authorityTopics('明天就给你发货')).toEqual(['date'])
    expect(authorityTopics('这单可以全额退款')).toEqual(['refund'])
    expect(authorityTopics('总价 299 元')).toEqual(['price'])
  })

  it('checks hand-edited text for numbers too', () => {
    const sources = [file('S1', '签收后 7 天内可以无理由退款。')]
    expect(gateEdited('签收后 7 天内可以退款。', sources, [], []).ok).toBe(true)
    expect(gateEdited('签收后 30 天内可以退款。', sources, [], []).ok).toBe(false)
    expect(gateEdited('可以退款。', [chat('C1', '能退吗')], [], []).ok).toBe(false)
  })
})

// ---------- must-test 1: two sources disagree ----------

describe('two sources disagree', () => {
  const sources = [chat('C1', '买了 10 天了还能退款吗？'), file('S1', '签收后 7 天内可以无理由退款。', '退款.md'), file('S2', '新版政策：签收后 15 天内可以无理由退款。', '2026新版.md')]

  it('blocks a draft that picks one side when the model reported the conflict', () => {
    const r = runGate({
      draft: '可以的，签收后 15 天内都能退款。',
      claims: [{ text: '签收后 15 天内都能退款', sources: ['S2'] }],
      missing: [],
      conflicts: [{ topic: '退款期限', sources: ['S1', 'S2'], note: '7 天还是 15 天' }],
      sources,
      removed: []
    })
    expect(r.ok).toBe(false)
    expect(r.issues.filter((x) => x.rule === 'conflict' && x.level === 'block').length).toBeGreaterThan(0)
  })

  it('blocks it even when the model did not report the conflict', () => {
    const r = runGate({
      draft: '可以的，签收后 15 天内都能退款。',
      claims: [{ text: '签收后 15 天内都能退款', sources: ['S2'] }],
      missing: [],
      conflicts: [],
      sources,
      removed: []
    })
    expect(r.ok).toBe(false)
    expect(r.claims[0].issues.join()).toContain('S2、S1')
  })

  it('passes once the user removes the outdated source', () => {
    const r = runGate({
      draft: '可以的，签收后 15 天内都能退款。',
      claims: [{ text: '签收后 15 天内都能退款', sources: ['S2'] }],
      missing: [],
      conflicts: [],
      sources,
      removed: ['S1']
    })
    expect(r.ok).toBe(true)
  })

  it('passes a draft that asks instead of choosing', () => {
    const r = runGate({
      draft: '我确认一下最新的退款期限，稍后回复你可以吗？',
      claims: [],
      missing: [{ what: '最新退款期限', ask: '' }],
      conflicts: [{ topic: '退款期限', sources: ['S1', 'S2'], note: '7 天还是 15 天' }],
      sources,
      removed: []
    })
    expect(r.ok).toBe(true)
    expect(r.issues.some((x) => x.rule === 'conflict' && x.level === 'warn')).toBe(true)
  })

  it('end to end: draft blocked, removing a source and regenerating passes, ids stay the same', async () => {
    const im = new FakeIm(snap('#support', [msg('Maya', '买了 10 天了还能退款吗？')]))
    const seen: TurnInput[] = []
    const svc = service(
      im,
      [
        JSON.stringify({ draft: '可以的，签收后 15 天内都能退款。', claims: [{ text: '签收后 15 天内都能退款', sources: ['S2'] }], missing: [], conflicts: [] }),
        JSON.stringify({ draft: '可以的，签收后 15 天内都能退款。', claims: [{ text: '签收后 15 天内都能退款', sources: ['S2'] }], missing: [], conflicts: [] })
      ],
      REFUND_HITS,
      seen
    )
    const d1 = await svc.generate({})
    expect(d1.gate.ok).toBe(false)
    await expect(svc.insert(d1.id, d1.draft)).rejects.toThrow('没过规则检查')
    expect(im.inserts).toEqual([])

    const d2 = await svc.generate({ fromDraftId: d1.id, removedSources: ['S1'] })
    expect(d2.sources.map((s) => s.id)).toEqual(['C1', 'S1', 'S2'])
    expect(d2.removedSources).toEqual(['S1'])
    expect(seen[1].history[0].parts[0]).toMatchObject({ type: 'text' })
    const prompt = (seen[1].history[0].parts[0] as { text: string }).text
    expect(prompt).not.toContain('7 天内')
    expect(d2.gate.ok).toBe(true)
  })
})

// ---------- must-test 2: switching chats after the draft ----------

describe('switching chats after generating', () => {
  const answer = JSON.stringify({ draft: '签收后 7 天内可以无理由退款。', claims: [{ text: '签收后 7 天内可以无理由退款', sources: ['S1'] }], missing: [], conflicts: [] })
  const hits = REFUND_HITS.slice(0, 1)

  it('refuses to insert into another chat, even when forced', async () => {
    const im = new FakeIm(snap('#support', [msg('Maya', '还能退款吗？')]))
    const svc = service(im, [answer], hits)
    const d = await svc.generate({})
    expect(d.gate.ok).toBe(true)

    im.current = snap('#random', [msg('Leo', '中午吃什么')])
    const c = await svc.check(d.id)
    expect(c.status).toBe('switched')
    expect(c.text).toContain('#support')
    for (const opts of [{}, { mode: 'replace' as const, allowNewMessages: true }]) {
      const err = await svc.insert(d.id, d.draft, opts).catch((e) => e)
      expect(err).toBeInstanceOf(InsertBlocked)
      expect((err as InsertBlocked).check.status).toBe('switched')
    }
    expect(im.inserts).toEqual([])
  })

  it('inserts again after switching back to the same chat', async () => {
    const original = snap('#support', [msg('Maya', '还能退款吗？')])
    const im = new FakeIm(original)
    const svc = service(im, [answer], hits)
    const d = await svc.generate({})
    im.current = snap('#random', [msg('Leo', '中午吃什么')])
    await expect(svc.insert(d.id, d.draft)).rejects.toBeInstanceOf(InsertBlocked)
    im.current = original
    const r = await svc.insert(d.id, d.draft)
    expect(r.status).toBe('ok')
    expect(im.inserts).toEqual([{ text: '签收后 7 天内可以无理由退款。', replace: false }])
  })

  it('asks before inserting when new messages came in', async () => {
    const im = new FakeIm(snap('#support', [msg('Maya', '还能退款吗？')]))
    const svc = service(im, [answer], hits)
    const d = await svc.generate({})
    im.current = snap('#support', [msg('Maya', '还能退款吗？'), msg('Maya', '算了，我想换货')])
    const err = await svc.insert(d.id, d.draft).catch((e) => e)
    expect((err as InsertBlocked).check.status).toBe('new-messages')
    expect((err as InsertBlocked).check.newMessages.map((m) => m.text)).toEqual(['算了，我想换货'])
    expect(im.inserts).toEqual([])
    expect((await svc.insert(d.id, d.draft, { allowNewMessages: true })).status).toBe('ok')
  })

  it('checkTarget: same title but none of the old messages is a switch', () => {
    const t = targetOf(snap('', [msg('A', 'one'), msg('B', 'two')]))
    expect(checkTarget(t, snap('', [msg('C', 'other')]), '').status).toBe('switched')
    expect(checkTarget(t, null, '').status).toBe('gone')
    expect(checkTarget(t, snap('', [msg('A', 'one'), msg('B', 'two')]), '').status).toBe('ok')
  })
})

// ---------- must-test 3: the user takes over the input box ----------

describe('when the user has typed in the input box', () => {
  const answer = JSON.stringify({ draft: '签收后 7 天内可以无理由退款。', claims: [{ text: '签收后 7 天内可以无理由退款', sources: ['S1'] }], missing: [], conflicts: [] })
  const hits = REFUND_HITS.slice(0, 1)

  it('never overwrites silently; after "not now" it checks again and continues', async () => {
    const im = new FakeIm(snap('#support', [msg('Maya', '还能退款吗？')]))
    const svc = service(im, [answer], hits)
    const d = await svc.generate({})

    im.input = '我先看看'
    const first = await svc.insert(d.id, d.draft).catch((e) => e)
    expect((first as InsertBlocked).check.status).toBe('taken-over')
    expect((first as InsertBlocked).check.inputText).toBe('我先看看')
    expect(im.inserts).toEqual([])

    // The user chose "先不插入" (no call) and kept typing. The next try reads the page again.
    im.input = '我先看看订单'
    const again = await svc.insert(d.id, d.draft).catch((e) => e)
    expect((again as InsertBlocked).check.inputText).toBe('我先看看订单')
    expect(im.inserts).toEqual([])

    // Meanwhile the chat moved on: the switch check still wins over any choice.
    im.current = snap('#other', [msg('Leo', 'hi')])
    expect(((await svc.insert(d.id, d.draft, { mode: 'append' }).catch((e) => e)) as InsertBlocked).check.status).toBe('switched')
    im.current = snap('#support', [msg('Maya', '还能退款吗？')])

    // Now the user picks "接在后面".
    const r = await svc.insert(d.id, d.draft, { mode: 'append' })
    expect(r.status).toBe('ok')
    expect(im.inserts).toEqual([{ text: '\n签收后 7 天内可以无理由退款。', replace: false }])
    expect(im.input).toBe('我先看看订单\n签收后 7 天内可以无理由退款。')
  })

  it('inserts without asking once the user cleared the box, and replaces its own earlier insert', async () => {
    const im = new FakeIm(snap('#support', [msg('Maya', '还能退款吗？')]))
    const svc = service(im, [answer, answer], hits)
    const d = await svc.generate({})
    im.input = '草稿'
    await expect(svc.insert(d.id, d.draft)).rejects.toBeInstanceOf(InsertBlocked)
    im.input = ''
    await svc.insert(d.id, d.draft)
    // A second draft replaces Wren's untouched text instead of asking.
    const d2 = await svc.generate({ fromDraftId: d.id })
    await svc.insert(d2.id, d2.draft)
    expect(im.inserts.at(-1)).toEqual({ text: '签收后 7 天内可以无理由退款。', replace: true })
  })

  it('"replace" only when the user chose it', async () => {
    const im = new FakeIm(snap('#support', [msg('Maya', '还能退款吗？')]))
    const svc = service(im, [answer], hits)
    const d = await svc.generate({})
    im.input = '旧的'
    await svc.insert(d.id, d.draft, { mode: 'replace' })
    expect(im.inserts).toEqual([{ text: '签收后 7 天内可以无理由退款。', replace: true }])
  })
})

// ---------- prompt, parsing, metrics ----------

describe('prompt and parsing', () => {
  it('numbers sources and puts the user notes in the prompt', () => {
    const s = snap('#support', [msg('Maya', '还能退吗', 'in', '09:12'), msg('我', '我查一下', 'out')])
    const sources = buildSources(s, REFUND_HITS)
    expect(sources.map((x) => `${x.id}:${x.kind}`)).toEqual(['C1:chat', 'C2:chat', 'S1:file', 'S2:file'])
    expect(sources[0].label).toBe('Maya · 09:12')
    const p = userPrompt(s, sources, { removedSources: ['S2'], rejected: [{ claim: '15 天', note: '已经改回 7 天' }], followUpOnly: true, instruction: '语气客气点' })
    expect(p).toContain('S1 退款.md › 退款政策 (第 3-4 行)')
    expect(p).not.toContain('S2 ')
    expect(p).toContain('已经改回 7 天')
    expect(p).toContain('only ask the other person')
    expect(p).toContain('语气客气点')
    expect(p).toContain('C2 我（用户本人）: 我查一下')
  })

  it('parses JSON wrapped in prose and drops bad ids', () => {
    const d = parseDraft('好的：\n```json\n{"draft":"可以","claims":[{"text":"可以","sources":["s1","X9", 3]}],"conflicts":[{"topic":"t","sources":["S1"]}]}\n```')
    expect(d.claims).toEqual([{ text: '可以', sources: ['S1'] }])
    expect(d.conflicts).toEqual([])
    expect(d.missing).toEqual([])
    expect(() => parseDraft('no json here')).toThrow('没有按格式')
  })
})

describe('metrics', () => {
  it('compares what was sent with what was inserted', () => {
    expect(compareSent('签收后 7 天内可以退款。', '签收后 7 天内可以退款。')).toEqual({ editRatio: 0, factEdit: false })
    const c = compareSent('签收后 7 天内可以退款。', '签收后 15 天内可以退款，谢谢。')
    expect(c.factEdit).toBe(true)
    expect(c.editRatio).toBeGreaterThan(0)
  })

  it('times drafts and spots the sent message after an insert', async () => {
    const im = new FakeIm(snap('#support', [msg('Maya', '还能退款吗？')]))
    const metrics = new GroundedMetrics()
    const svc = new GroundedService({
      im,
      knowledge: { search: async () => REFUND_HITS.slice(0, 1), enabled: () => [{ name: 'k' }] },
      provider: fakeProvider([JSON.stringify({ draft: '签收后 7 天内可以无理由退款。', claims: [{ text: '签收后 7 天内可以无理由退款', sources: ['S1'] }] })]),
      metrics
    })
    const d = await svc.generate({})
    await svc.insert(d.id, d.draft)
    svc.observe(snap('#support', [msg('Maya', '还能退款吗？'), msg('我', '签收后 7 天内可以无理由退款，放心。', 'out')]))
    const s = metrics.summary()
    expect(s).toMatchObject({ drafts: 1, inserted: 1, compared: 1, factEdits: 0 })
    expect(s.medianMsToSendable).not.toBeNull()
    expect(s.avgEditRatio).toBeGreaterThan(0)
  })
})
