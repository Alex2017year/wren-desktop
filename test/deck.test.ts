import { describe, expect, it, beforeAll } from 'vitest'
import { access, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readZip, writeZip } from '../src/main/deck/zip'
import { findSlide, findTokens, openDeck } from '../src/main/deck/pptx'
import { defaultPeriod, parseCsv, readDataFile } from '../src/main/deck/data'
import { evaluate, parseFormula } from '../src/main/deck/formula'
import { formatValue, parseFormat, parseValue, withGrouping } from '../src/main/deck/format'
import { DeckService, findConflicts, parseMappings, periodText } from '../src/main/deck/service'
import type { Provider, TurnInput } from '../src/main/agent/providers/types'

const FIX = join(__dirname, 'fixtures/deck')
const PPTX = join(FIX, 'weekly-report.pptx')
const CSV = join(FIX, 'daily_metrics.csv')

const fs = {
  read: (p: string) => readFile(p),
  write: (p: string, d: Buffer) => writeFile(p, d),
  exists: (p: string) =>
    access(p).then(
      () => true,
      () => false
    )
}

let dir = ''
let csvText = ''
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wren-deck-'))
  csvText = await readFile(CSV, 'utf8')
})

/** Write a variant of the sample data: change rows, then save under a new name. */
async function variant(name: string, edit: (rows: string[][]) => string[][]): Promise<string> {
  const rows = parseCsv(csvText)
  const out = edit(rows)
  const p = join(dir, name)
  await writeFile(p, out.map((r) => r.join(',')).join('\n'))
  return p
}

function col(rows: string[][], name: string): number {
  return rows[0].indexOf(name)
}

function provider(reply: string, seen: TurnInput[] = []): () => Provider {
  return () => ({
    id: 'fake',
    async runTurn(input: TurnInput) {
      seen.push(input)
      return { parts: [{ type: 'text', text: reply }], stopReason: 'end_turn' }
    }
  }) as unknown as Provider
}

describe('zip', () => {
  it('round-trips stored and deflated entries', () => {
    const files = [
      { name: '[Content_Types].xml', data: Buffer.from('<Types/>') },
      { name: 'ppt/slides/slide1.xml', data: Buffer.from('x'.repeat(5000)) }
    ]
    const back = readZip(writeZip(files))
    expect(back.map((f) => f.name)).toEqual(files.map((f) => f.name))
    expect(back[1].data.equals(files[1].data)).toBe(true)
  })
})

describe('reading the deck', () => {
  it('finds the 变现效率 slide and every number on it with a label', async () => {
    const deck = openDeck(await readFile(PPTX))
    expect(deck.slides.map((s) => s.title)).toEqual(['经营分析周报', '1. 用户规模', '2. 变现效率'])
    const slide = findSlide(deck, '变现效率')!
    expect(findSlide(deck, '2')!.index).toBe(slide.index)
    const tokens = findTokens(slide, deck.height)
    const byLabel = Object.fromEntries(tokens.map((t) => [t.label, t.text]))
    expect(byLabel['日均 DAU']).toBe('21,406')
    expect(byLabel['ARPDAU · 环比']).toBe('-2.3%')
    expect(byLabel['内购收入 · 上期']).toBe('$21,005')
    expect(tokens.find((t) => t.kind === 'period')!.text).toBe('2023-01-10 至 2023-01-16')
    // The "2." in the title and the footer are not metrics.
    expect(tokens.some((t) => t.text === '2')).toBe(false)
  })
})

describe('numbers', () => {
  it('writes a new value the way the old one was written', () => {
    expect(formatValue(0.0881, parseFormat('+8.2%'))).toBe('+8.8%')
    expect(formatValue(-0.006, parseFormat('-2.3%'))).toBe('-0.6%')
    expect(formatValue(43178.58, parseFormat('$32,118'))).toBe('$43,179')
    expect(formatValue(0.20607, parseFormat('$0.214'))).toBe('$0.206')
    expect(formatValue(0.016, parseFormat('+1.2pp'))).toBe('+1.6pp')
    expect(formatValue(12345, parseFormat('1.2万'))).toBe('1.2万')
    expect(parseValue('71.4%')).toBeCloseTo(0.714)
    expect(formatValue(1204, withGrouping(parseFormat('$952'), '$952', 1204))).toBe('$1,204')
  })

  it('computes from the data with a period and the one before it', () => {
    const t = readDataFile(CSV, 'daily_metrics.csv', Buffer.from(csvText))
    const p = defaultPeriod([t], 7)!
    expect(p).toEqual({ from: '2023-01-24', to: '2023-01-30', prevFrom: '2023-01-17', prevTo: '2023-01-23' })
    const r = evaluate(parseFormula('sum(Total_Revenue)'), [t], p)
    expect(r.value).toBeCloseTo(43178.58, 1)
    expect(r.sources[0]).toMatchObject({ file: 'daily_metrics.csv', column: 'Total_Revenue', rows: 7 })
    expect(evaluate(parseFormula('growth(sum(Total_Revenue))'), [t], p).value).toBeCloseTo(43178.582 / 39928.422 - 1, 6)
  })

  it('rewrites the period in the old style', () => {
    expect(periodText('2023-01-10 至 2023-01-16', { from: '2023-01-24', to: '2023-01-30' })).toBe('2023-01-24 至 2023-01-30')
    expect(periodText('2023年1月3日到1月9日', { from: '2023-02-01', to: '2023-02-07' })).toBe('2023年1月3日到1月9日'.replace('2023年1月3日', '2023年2月1日'))
  })
})

describe('DeckService', () => {
  it('updates every metric from the data, saves a new file and reads it back', async () => {
    const svc = new DeckService({ fs })
    const pptx = join(dir, 'report.pptx')
    await writeFile(pptx, await readFile(PPTX))
    const before = await readFile(pptx)
    const a = await svc.analyze({ pptx, data: [CSV] })
    expect(a.slideTitle).toBe('2. 变现效率')
    expect(a.ok).toBe(true)
    const get = (label: string) => a.slots.find((s) => s.label === label)!
    expect(get('统计周期').newText).toBe('2023-01-24 至 2023-01-30')
    expect(get('日均 DAU').newText).toBe('29,934')
    expect(get('周总收入').newText).toBe('$43,179')
    expect(get('内购收入占比').newText).toBe('69.1%')
    expect(get('ARPDAU').newText).toBe('$0.206')
    expect(get('广告收入 · 环比').newText).toBe('+2.9%') // was "-2.4%": a signed figure stays signed
    expect(get('内购收入 · 上期').formula).toBe('sum(IAP_Revenue@prev)')
    expect(get('周总收入').sources[0]).toMatchObject({ column: 'Total_Revenue', from: '2023-01-24', to: '2023-01-30' })

    const out = await svc.defaultOutput(a.id)
    expect(out).toBe(join(dir, 'report-更新到2023-01-30.pptx'))
    const r = await svc.write(a.id)
    expect(r.mismatches).toEqual([])
    expect(r.untouchedSlides).toBe(true)
    expect(r.verified).toBe(r.changed)
    // The original is untouched.
    expect((await readFile(pptx)).equals(before)).toBe(true)
    // The new deck reads back with the new numbers, and a second save does not overwrite the first.
    const back = openDeck(await readFile(r.path))
    const texts = findTokens(findSlide(back, '变现效率')!, back.height).map((t) => t.text)
    expect(texts).toContain('$43,179')
    expect(texts).not.toContain('$32,118')
    expect(await svc.defaultOutput(a.id)).toBe(join(dir, 'report-更新到2023-01-30-2.pptx'))
  })

  it('refuses to overwrite the original', async () => {
    const svc = new DeckService({ fs })
    const a = await svc.analyze({ pptx: PPTX, data: [CSV] })
    await expect(svc.write(a.id, PPTX)).rejects.toThrow('不会覆盖原文件')
  })

  it('blocks when a day is missing or a value is empty', async () => {
    const gap = await variant('gap.csv', (rows) => rows.filter((r) => r[0] !== '2023-01-27'))
    const svc = new DeckService({ fs })
    const a = await svc.analyze({ pptx: PPTX, data: [gap] })
    expect(a.ok).toBe(false)
    expect(a.slots.find((s) => s.label === '周总收入')!.status).toBe('missing')
    expect(a.issues.some((i) => i.level === 'block' && i.text.includes('缺本期 2023-01-27'))).toBe(true)
    await expect(svc.write(a.id, join(dir, 'x.pptx'))).rejects.toThrow('没过检查')

    const empty = await variant('empty.csv', (rows) => {
      const c = col(rows, 'DAU')
      return rows.map((r) => (r[0] === '2023-01-20' ? r.map((v, i) => (i === c ? '' : v)) : r))
    })
    const b = await svc.analyze({ pptx: PPTX, data: [empty] })
    expect(b.issues.some((i) => i.text.includes('有 1 行上期的 DAU 是空的'))).toBe(true)
    // A metric that doesn't use DAU is still fine.
    expect(b.slots.find((s) => s.label === '周总收入')!.status).toBe('changed')
  })

  it('blocks when two data files disagree, until one is removed', async () => {
    const finance = await variant('finance.csv', (rows) => {
      const c = col(rows, 'Total_Revenue')
      return rows.map((r, i) => (i === 0 ? [r[0], r[c]] : [r[0], r[0] === '2023-01-26' ? String(Number(r[c]) * 1.05) : r[c]]))
    })
    expect(findConflicts([readDataFile(CSV, 'a.csv', Buffer.from(csvText)), readDataFile(finance, 'b.csv', await readFile(finance))])).toHaveLength(1)
    const svc = new DeckService({ fs })
    const a = await svc.analyze({ pptx: PPTX, data: [CSV, finance] })
    expect(a.ok).toBe(false)
    const msg = a.issues.find((i) => i.text.includes('对不上'))!
    expect(msg.text).toContain('daily_metrics.csv 和 finance.csv 的 Total_Revenue 对不上（2023-01-26')
    // DAU only comes from one file, so it is not blocked.
    expect(a.slots.find((s) => s.label === '日均 DAU')!.issues).toEqual([])
    const b = await svc.edit(a.id, { kind: 'removeData', path: finance, removed: true })
    expect(b.ok).toBe(true)
    expect(b.data.find((d) => d.path === finance)!.removed).toBe(true)
  })

  it('catches a sentence whose word no longer matches the number, and fixes the word', async () => {
    // Revenue falls 20% in the latest week, but the sentence says 增长.
    const down = await variant('down.csv', (rows) => {
      const cols = ['IAP_Revenue', 'Ad_Revenue', 'Total_Revenue', 'ARPDAU'].map((n) => col(rows, n))
      return rows.map((r, i) => (i > 0 && r[0] >= '2023-01-24' ? r.map((v, k) => (cols.includes(k) ? String(Number(v) * 0.8) : v)) : r))
    })
    const svc = new DeckService({ fs })
    const a = await svc.analyze({ pptx: PPTX, data: [down] })
    const sentence = a.slots.find((s) => s.label === '本期总收入环比增长')!
    expect(sentence.newText).toMatch(/^\d/) // written without a sign after 增长
    const word = a.slots.find((s) => s.kind === 'word')!
    expect(word.label).toBe('把“增长”改成“下降”')
    expect(a.ok).toBe(false)
    const b = await svc.edit(a.id, { kind: 'accept', slot: word.id, accept: true })
    expect(b.ok).toBe(true)
    const r = await svc.write(a.id, join(dir, 'down.pptx'))
    expect(r.mismatches).toEqual([])
    const back = openDeck(await readFile(r.path))
    const para = findSlide(back, '变现效率')!.blocks.flatMap((bl) => bl.paras.map((p) => p.text)).find((t) => t.startsWith('本期总收入'))
    expect(para).toMatch(/^本期总收入环比下降 \d+\.\d%，主要来自内购。$/)
  })

  it('blocks a number with no formula until it is kept or given one', async () => {
    const svc = new DeckService({ fs })
    const a = await svc.analyze({ pptx: PPTX, data: [CSV] })
    const id = a.slots.find((s) => s.label === 'ARPDAU')!.id
    const b = await svc.edit(a.id, { kind: 'formula', slot: id, formula: null })
    expect(b.ok).toBe(false)
    expect(b.slots.find((s) => s.id === id)!.status).toBe('unmapped')
    const c = await svc.edit(a.id, { kind: 'keep', slot: id, keep: true })
    expect(c.ok).toBe(true)
    expect(c.slots.find((s) => s.id === id)!.newText).toBe('$0.214')
    // A percentage given a formula that is not a ratio is caught.
    const pct = a.slots.find((s) => s.label === '内购收入占比')!.id
    const d = await svc.edit(a.id, { kind: 'formula', slot: pct, formula: 'sum(IAP_Revenue)' })
    expect(d.issues.some((i) => i.text.includes('原来是百分比'))).toBe(true)
    await expect(svc.edit(a.id, { kind: 'formula', slot: pct, formula: 'sum(' })).rejects.toThrow('公式写法不对')
    // A hand-typed value passes with a warning that it has no source.
    const e = await svc.edit(a.id, { kind: 'text', slot: pct, text: '70.0%' })
    expect(e.ok).toBe(true)
    expect(e.issues.some((i) => i.level === 'warn' && i.text.includes('手填'))).toBe(true)
  })

  it('asks the model only for formulas, and drops any it makes up', async () => {
    // Without the IAP column the rules cannot map the 内购 numbers.
    const noIap = await variant('no-iap.csv', (rows) => {
      const c = col(rows, 'IAP_Revenue')
      return rows.map((r) => [...r.slice(0, c), ...r.slice(c + 1)].concat(r === rows[0] ? ['Store_Sales'] : [r[c]]))
    })
    const seen: TurnInput[] = []
    const reply = JSON.stringify({
      mappings: [
        { id: 'x', formula: 'sum(Store_Sales)', why: 'not asked' },
        { id: '__IAP__', formula: 'sum(Store_Sales)', why: 'Store_Sales 就是内购收入' },
        { id: '__SHARE__', formula: '0.714', why: 'made up' }
      ]
    })
    const svc0 = new DeckService({ fs })
    const pre = await svc0.analyze({ pptx: PPTX, data: [noIap] })
    const iap = pre.slots.find((s) => s.label === '内购收入 · 本期')!
    const share = pre.slots.find((s) => s.label === '内购收入占比')!
    expect(iap.status).toBe('unmapped')
    const svc = new DeckService({ fs, provider: provider(reply.replace('__IAP__', iap.id).replace('__SHARE__', share.id), seen) })
    const a = await svc.analyze({ pptx: PPTX, data: [noIap] })
    expect(seen).toHaveLength(1)
    expect((seen[0].history[0].parts[0] as { text: string }).text).toContain('Store_Sales')
    const got = a.slots.find((s) => s.id === iap.id)!
    expect(got).toMatchObject({ formula: 'sum(Store_Sales)', formulaFrom: 'model', newText: '$29,825' })
    expect(a.slots.find((s) => s.id === share.id)!.status).toBe('unmapped')
    expect(a.usedModel).toBe(true)
  })

  it('reads the model reply leniently', () => {
    expect(parseMappings('好的：\n{"mappings":[{"id":"a","formula":"sum(x)","why":"y"}]}')).toEqual([{ id: 'a', formula: 'sum(x)', why: 'y' }])
    expect(() => parseMappings('no json')).toThrow()
  })

  it('says which slides there are when the asked one is missing', async () => {
    const svc = new DeckService({ fs })
    await expect(svc.analyze({ pptx: PPTX, data: [CSV], slide: '留存' })).rejects.toThrow('1. 经营分析周报；2. 1. 用户规模；3. 2. 变现效率')
  })
})
