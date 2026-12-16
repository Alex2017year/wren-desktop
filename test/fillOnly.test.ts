import { describe, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'

// A fake WebContents whose page is a jsdom window, so the real page scripts run against real DOM.
const fakes = new Map<number, unknown>()
vi.mock('electron', () => ({ webContents: { fromId: (id: number) => fakes.get(id) } }))
const { BrowserController } = await import('../src/main/browser/controller')
const { browserTools } = await import('../src/main/tools/browserTools')
const { systemPrompt } = await import('../src/main/agent/systemPrompt')

const ADMIN = `<!doctype html><title>客户资料</title><body>
<h1>客户资料审核</h1>
<form id="f">
  <label for="name">客户姓名</label><input id="name">
  <label for="tier">等级</label><select id="tier"><option>普通</option><option>VIP</option></select>
  <label><input type="checkbox" id="kyc"> 已核验身份</label>
  <button type="button" id="add">添加一行</button>
  <button id="go">提交审核</button>
</form>
<button type="button" id="draft">保存草稿</button>
<button type="button" id="more">展开详情</button>
<input type="submit" id="legacy" value="Go" form="f">
</body>`

let nextId = 1
function setup(fillOnly: boolean) {
  const dom = new JSDOM(ADMIN, { runScripts: 'outside-only', url: 'https://admin.example/customer/42' })
  const w = dom.window
  w.Element.prototype.getBoundingClientRect = function () {
    return { left: 10, top: 10, width: 100, height: 20, right: 110, bottom: 30, x: 10, y: 10, toJSON() {} } as DOMRect
  }
  w.document.elementFromPoint = () => null
  w.Element.prototype.scrollIntoView = function () {}
  w.scrollBy = () => {}
  const events: Array<{ type: string; keyCode?: string }> = []
  const wc = {
    executeJavaScript: async (s: string) => w.eval(s),
    sendInputEvent: (e: { type: string; keyCode?: string }) => events.push(e),
    insertText: async (t: string) => {
      const el = w.document.activeElement as HTMLInputElement
      el.value = (el.value || '') + t
    },
    getZoomFactor: () => 1,
    isDestroyed: () => false,
    isLoading: () => false,
    once() {},
    on() {},
    removeListener() {},
    setWindowOpenHandler() {},
    getURL: () => w.location.href,
    getTitle: () => w.document.title
  }
  const id = nextId++
  fakes.set(id, wc)
  const browser = new BrowserController()
  browser.attach('t1', id)
  browser.fillOnly = () => fillOnly
  const refOf = async (domId: string): Promise<string> => {
    const snap = await browser.snapshot()
    const el = w.document.getElementById(domId)!
    expect(snap.snapshot).toContain(`[ref=${el.getAttribute('data-wren-ref')}]`)
    return el.getAttribute('data-wren-ref')!
  }
  const mouse = () => events.filter((e) => e.type === 'mouseDown').length
  const enters = () => events.filter((e) => e.type === 'keyDown' && e.keyCode === 'Enter').length
  return { browser, w, refOf, mouse, enters }
}

describe('browser fill-only mode', () => {
  it('marks submit-like controls in the snapshot and nothing else', async () => {
    const { browser } = setup(true)
    const s = (await browser.snapshot()).snapshot
    const marked = s.split('\n').filter((l) => l.includes('[submit: left to the user]'))
    expect(marked.map((l) => l.match(/"([^"]*)"/)![1]).sort()).toEqual(['Go', '保存草稿', '提交审核'].sort())
  })

  it('refuses clicks that submit, save or send, and allows the rest', async () => {
    const { browser, refOf, mouse } = setup(true)
    for (const id of ['go', 'draft', 'legacy']) {
      await expect(browser.click(await refOf(id))).rejects.toThrow(/Did not click .*Fill-only mode is on/)
    }
    expect(mouse()).toBe(0)
    await browser.click(await refOf('more'))
    await browser.click(await refOf('add'))
    expect(mouse()).toBe(2)
  })

  it('types without pressing Enter, refuses Enter, and lists and outlines what it filled', async () => {
    const { browser, w, refOf, enters } = setup(true)
    const msg = await browser.type(await refOf('name'), '张三', { submit: true })
    expect(msg).toMatch(/Did not press Enter/)
    await expect(browser.pressKey('Enter')).rejects.toThrow(/Enter can submit/)
    await expect(browser.pressKey('cmd+Enter')).rejects.toThrow(/Enter can submit/)
    expect(enters()).toBe(0)
    await browser.selectOption(await refOf('tier'), ['VIP'])
    await browser.click(await refOf('kyc'))

    const f = await browser.filledFields()
    expect(f.fields.map((x) => [x.name, x.value])).toEqual([
      ['客户姓名', '张三'],
      ['等级', 'VIP'],
      ['已核验身份', 'unchecked']
    ])
    expect(w.document.getElementById('name')!.hasAttribute('data-wren-filled')).toBe(true)
    expect((await browser.snapshot()).snapshot).toMatch(/客户姓名.*\[filled by you\]/)

    const tool = browserTools(browser).find((t) => t.name === 'browser_filled_fields')!
    const out = await tool.run({}, {} as never)
    expect(out[0]).toMatchObject({ type: 'text' })
    expect((out[0] as { text: string }).text).toContain('textbox "客户姓名"')
    expect((out[0] as { text: string }).text).toContain('Nothing was submitted.')
  })

  it('refuses Space on a focused submit button', async () => {
    const { browser, w } = setup(true)
    ;(w.document.getElementById('go') as HTMLButtonElement).focus()
    await expect(browser.pressKey('Space')).rejects.toThrow(/focused element/)
    ;(w.document.getElementById('more') as HTMLButtonElement).focus()
    await expect(browser.pressKey('Space')).resolves.toMatch(/Pressed/)
  })

  it('changes nothing when the mode is off', async () => {
    const { browser, refOf, mouse, enters } = setup(false)
    expect((await browser.snapshot()).snapshot).not.toContain('[submit:')
    await browser.click(await refOf('go'))
    expect(mouse()).toBe(1)
    await browser.type(await refOf('name'), 'x', { submit: true })
    expect(enters()).toBe(1)
    const tool = browserTools(browser).find((t) => t.name === 'browser_filled_fields')!
    expect((await tool.run({}, {} as never))[0]).toMatchObject({ text: expect.stringMatching(/off/) })
  })

  it('tells the model about the mode only when it is on', () => {
    const on = systemPrompt({ computerUse: false, platform: 'darwin', browserFillOnly: true })
    const off = systemPrompt({ computerUse: false, platform: 'darwin' })
    expect(on).toContain('Fill-only mode is on')
    expect(off).not.toContain('Fill-only mode')
  })
})
