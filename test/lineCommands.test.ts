import { describe, expect, it } from 'vitest'
import { LineParser, normalizeToolMarkup, parseLine } from '../src/main/voice/lineCommands'

const ctx = { width: 1000, height: 600, elements: new Set([3, 12]) }

describe('line command grammar', () => {
  it('parses each verb', () => {
    expect(parseLine('click 10 20', ctx)).toEqual({ verb: 'click', x: 10, y: 20, button: 'left', count: 1 })
    expect(parseLine('click 10 20 right', ctx)).toEqual({ verb: 'click', x: 10, y: 20, button: 'right', count: 1 })
    expect(parseLine('click 10 20 x2', ctx)).toEqual({ verb: 'click', x: 10, y: 20, button: 'left', count: 2 })
    expect(parseLine('double 5 6', ctx)).toEqual({ verb: 'click', x: 5, y: 6, button: 'left', count: 2 })
    expect(parseLine('drag 1 2 30 40', ctx)).toEqual({ verb: 'drag', x1: 1, y1: 2, x2: 30, y2: 40 })
    expect(parseLine('scroll 500 300 down 5', ctx)).toEqual({ verb: 'scroll', x: 500, y: 300, direction: 'down', amount: 5 })
    expect(parseLine('scroll 500 300 up', ctx)).toEqual({ verb: 'scroll', x: 500, y: 300, direction: 'up', amount: 3 })
    expect(parseLine('type "你好 world"', ctx)).toEqual({ verb: 'type', text: '你好 world' })
    expect(parseLine('press cmd+t', ctx)).toEqual({ verb: 'press', combo: 'cmd+t', count: 1 })
    expect(parseLine('press down x3', ctx)).toEqual({ verb: 'press', combo: 'down', count: 3 })
    expect(parseLine('wait 400', ctx)).toEqual({ verb: 'wait', ms: 400 })
    expect(parseLine('open "Safari"', ctx)).toEqual({ verb: 'open', app: 'Safari' })
    expect(parseLine('say "好的，正在打开"', ctx)).toEqual({ verb: 'say', text: '好的，正在打开' })
    expect(parseLine('done "已经打开了新标签页"', ctx)).toEqual({ verb: 'done', text: '已经打开了新标签页' })
  })

  it('acts on accessibility elements by number', () => {
    expect(parseLine('click #12', ctx)).toEqual({ verb: 'press_el', id: 12 })
    expect(parseLine('press #3', ctx)).toEqual({ verb: 'press_el', id: 3 })
    expect(parseLine('focus #3', ctx)).toEqual({ verb: 'focus_el', id: 3 })
    expect(parseLine('type #12 "abc"', ctx)).toEqual({ verb: 'type', text: 'abc', id: 12 })
  })

  it('accepts what models actually write', () => {
    expect(parseLine('- click 10 20', ctx)).toMatchObject({ verb: 'click', x: 10, y: 20 })
    expect(parseLine('2. click(10, 20)', ctx)).toMatchObject({ verb: 'click', x: 10, y: 20 })
    expect(parseLine('`press return`', ctx)).toEqual({ verb: 'press', combo: 'return', count: 1 })
    expect(parseLine('type “smart quotes”', ctx)).toEqual({ verb: 'type', text: 'smart quotes' })
    expect(parseLine('CLICK 10, 20', ctx)).toMatchObject({ verb: 'click', x: 10, y: 20 })
    expect(parseLine('type "say \\"hi\\""', ctx)).toEqual({ verb: 'type', text: 'say "hi"' })
  })

  it('ignores prose and fences, and reports bad lines', () => {
    expect(parseLine('I will open Safari now.', ctx)).toBeNull()
    expect(parseLine('```', ctx)).toBeNull()
    expect(parseLine('', ctx)).toBeNull()
    expect(parseLine('click 2000 20', ctx)).toMatchObject({ verb: 'invalid' })
    expect(parseLine('click #99', ctx)).toMatchObject({ verb: 'invalid' })
    expect(parseLine('click ten twenty', ctx)).toMatchObject({ verb: 'invalid' })
    expect(parseLine('wait 999999', ctx)).toEqual({ verb: 'wait', ms: 5000 })
  })
})

describe('incremental parsing', () => {
  it('yields a command only once its line is complete, each line once', () => {
    const p = new LineParser(ctx)
    expect(p.feed('click 10 2')).toEqual([])
    expect(p.feed('click 10 20\ntype "a')).toEqual([{ verb: 'click', x: 10, y: 20, button: 'left', count: 1 }])
    // The provider hands over the whole text so far each time.
    expect(p.feed('click 10 20\ntype "ab"\npress ret')).toEqual([{ verb: 'type', text: 'ab' }])
    expect(p.feed('click 10 20\ntype "ab"\npress return')).toEqual([])
    expect(p.finish()).toEqual([{ verb: 'press', combo: 'return', count: 1 }])
    expect(p.finish()).toEqual([])
  })

  it('stops yielding after done', () => {
    const p = new LineParser(ctx)
    expect(p.feed('done "ok"\nclick 1 1\n')).toEqual([{ verb: 'done', text: 'ok' }])
    expect(p.finish()).toEqual([])
  })

  it('notices when the text it already ran is rewritten', () => {
    const p = new LineParser(ctx)
    p.feed('click 10 20\n')
    expect(() => p.feed('click 99 99\n')).toThrow(/diverged/)
  })
})

describe('prose is not a command', () => {
  it('ignores a sentence that starts with a verb', () => {
    const ctx = { width: 100, height: 100, elements: new Set<number>() }
    expect(parseLine('Press Cmd+T to open a new tab.', ctx)).toBeNull()
    expect(parseLine('press cmd+t x2', ctx)).toEqual({ verb: 'press', combo: 'cmd+t', count: 2 })
  })
})

describe('tool-call markup in the text', () => {
  it('turns DeepSeek DSML tool calls into command lines', () => {
    const dsml = '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="click">\n<｜｜DSML｜｜ parameter name="x" string="false">1004</｜｜DSML｜｜ parameter>\n<｜｜DSML｜｜ parameter name="y" string="false">318</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'
    const out = normalizeToolMarkup(dsml)
    const ctx = { width: 2000, height: 1000, elements: new Set<number>() }
    const p = new LineParser(ctx)
    expect([...p.feed(out), ...p.finish()]).toEqual([{ verb: 'click', x: 1004, y: 318, button: 'left', count: 1 }])
  })
  it('maps computer-tool style calls and keeps plain text untouched', () => {
    const t = 'ok\n<｜｜DSML｜｜ invoke name="computer"><｜｜DSML｜｜ parameter name="action" string="true">key</｜｜DSML｜｜ parameter><｜｜DSML｜｜ parameter name="text" string="true">cmd+t</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke>'
    expect(normalizeToolMarkup(t)).toContain('press cmd+t')
    expect(normalizeToolMarkup('click 1 2\n')).toBe('click 1 2\n')
  })
  it('stays append-only while a call is still streaming', () => {
    const full = 'say "好"\n<｜｜DSML｜｜ invoke name="type"><｜｜DSML｜｜ parameter name="text" string="true">天气</｜｜DSML｜｜ parameter></｜｜DSML｜｜ invoke>'
    const p = new LineParser({ width: 100, height: 100, elements: new Set() })
    const cmds = []
    for (let i = 1; i <= full.length; i++) cmds.push(...p.feed(normalizeToolMarkup(full.slice(0, i))))
    cmds.push(...p.finish())
    expect(cmds.map((c) => c.verb)).toEqual(['say', 'type'])
  })
})
