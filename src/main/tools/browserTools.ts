import { z } from 'zod'
import { normalizeUrl, type BrowserController } from '../browser/controller'
import { defineTool, text, type ToolSpec } from './types'

const ref = z.string().regex(/^e\d+$/).describe('Element ref from the latest browser_snapshot, e.g. "e12"')

export function browserTools(browser: BrowserController): ToolSpec[] {
  const snapshotText = async (offset = 0): Promise<string> => {
    const s = await browser.snapshot(offset)
    const more = s.truncated ? `\n[Snapshot truncated. Call browser_snapshot with offset=${offset + s.snapshot.length} for more.]` : ''
    return `URL: ${s.url}\nTitle: ${s.title}\nScroll: ${s.scroll.y}/${s.scroll.height}px (viewport ${s.scroll.viewport}px)\n\n${s.snapshot}${more}`
  }

  return [
    defineTool({
      name: 'browser_navigate',
      group: 'browser',
      description:
        'Open a URL (or search terms) in the browser in the right-hand sidebar, which the user can see. Returns the page snapshot.',
      schema: z.object({ url: z.string().min(1).describe('Full URL, bare domain, or search terms') }),
      describe: (i) => `打开 ${i.url}`,
      run: async (i) => {
        await browser.navigate(i.url)
        return text(await snapshotText())
      }
    }),
    defineTool({
      name: 'browser_snapshot',
      group: 'browser',
      description:
        'Structured snapshot of the current page: headings, text and every interactive element with a ref ([ref=e12]). ' +
        'Use refs with the other browser_* tools. Take a fresh snapshot after the page changes.',
      schema: z.object({ offset: z.number().int().min(0).optional().describe('Continue a truncated snapshot') }),
      describe: () => '读取页面结构',
      run: async (i) => text(await snapshotText(i.offset ?? 0))
    }),
    defineTool({
      name: 'browser_click',
      group: 'browser',
      description: 'Click an element by ref with a real mouse event.',
      schema: z.object({
        ref,
        double: z.boolean().optional(),
        button: z.enum(['left', 'right']).optional()
      }),
      describe: (i) => `点击 ${i.ref}`,
      run: async (i) => text(await browser.click(i.ref, { double: i.double, button: i.button }))
    }),
    defineTool({
      name: 'browser_hover',
      group: 'browser',
      description: 'Move the mouse over an element (opens hover menus).',
      schema: z.object({ ref }),
      describe: (i) => `悬停 ${i.ref}`,
      run: async (i) => text(await browser.hover(i.ref))
    }),
    defineTool({
      name: 'browser_type',
      group: 'browser',
      description:
        'Type text into an input, textarea or contenteditable element. Replaces existing content unless clear=false. ' +
        'Set submit=true to press Enter afterwards (refused in fill-only mode).',
      schema: z.object({
        ref,
        text: z.string(),
        clear: z.boolean().optional(),
        submit: z.boolean().optional()
      }),
      describe: (i) => `在 ${i.ref} 输入`,
      run: async (i) => text(await browser.type(i.ref, i.text, { clear: i.clear, submit: i.submit }))
    }),
    defineTool({
      name: 'browser_select_option',
      group: 'browser',
      description: 'Choose option(s) of a <select> element by value or visible text.',
      schema: z.object({ ref, values: z.array(z.string()).min(1) }),
      describe: (i) => `选择 ${i.values.join(', ')}`,
      run: async (i) => text(await browser.selectOption(i.ref, i.values))
    }),
    defineTool({
      name: 'browser_press_key',
      group: 'browser',
      description: 'Press a key or combination in the page, e.g. "Enter", "Escape", "ArrowDown", "cmd+a".',
      schema: z.object({ key: z.string().min(1) }),
      describe: (i) => `按键 ${i.key}`,
      run: async (i) => text(await browser.pressKey(i.key))
    }),
    defineTool({
      name: 'browser_scroll',
      group: 'browser',
      description: 'Scroll the page (or a scrollable element by ref). amount is in steps of 100px.',
      schema: z.object({
        direction: z.enum(['up', 'down', 'left', 'right']),
        amount: z.number().int().min(1).max(50).optional(),
        ref: ref.optional()
      }),
      describe: (i) => `滚动 ${i.direction}`,
      run: async (i) => text(await browser.scroll(i.direction, i.amount ?? 5, i.ref))
    }),
    defineTool({
      name: 'browser_read_text',
      group: 'browser',
      description: 'Plain visible text of the page, for reading articles and long content.',
      schema: z.object({ offset: z.number().int().min(0).optional() }),
      describe: () => '读取页面文字',
      run: async (i) => {
        const t = await browser.pageText(i.offset ?? 0)
        const more = t.truncated ? `\n[Truncated. Call again with offset=${(i.offset ?? 0) + t.text.length}.]` : ''
        return text(`URL: ${t.url}\nTitle: ${t.title}\n\n${t.text}${more}`)
      }
    }),
    defineTool({
      name: 'browser_screenshot',
      group: 'browser',
      description: 'Screenshot of the visible part of the page, when layout or images matter.',
      schema: z.object({}),
      describe: () => '页面截图',
      run: async () => [{ type: 'image', image: await browser.screenshot() }]
    }),
    defineTool({
      name: 'browser_back',
      group: 'browser',
      description: 'Go back in the browser history.',
      schema: z.object({}),
      describe: () => '后退',
      run: async () => text(`Now at ${await browser.back()}`)
    }),
    defineTool({
      name: 'browser_forward',
      group: 'browser',
      description: 'Go forward in the browser history.',
      schema: z.object({}),
      describe: () => '前进',
      run: async () => text(`Now at ${await browser.forward()}`)
    }),
    defineTool({
      name: 'browser_tabs',
      group: 'browser',
      description:
        'List, open, switch or close tabs in the right panel. Browser tools act on the active web tab. ' +
        'IM tabs (WhatsApp, Telegram…) are listed but are read with the im_* tools, not the browser tools.',
      schema: z.object({
        action: z.enum(['list', 'new', 'switch', 'close']),
        url: z.string().optional().describe('For new: the URL to open'),
        tab_id: z.string().optional().describe('For switch and close')
      }),
      describe: (i) => ({ list: '查看标签页', new: '新开标签页', switch: '切换标签页', close: '关闭标签页' })[i.action],
      run: async (i) => {
        if (i.action === 'new') {
          const { tabId } = await browser.openTab(i.url ? normalizeUrl(i.url) : 'about:blank', true)
          await browser.waitForLoad()
          return text(`Opened tab ${tabId}.${i.url ? '\n\n' + (await snapshotText()) : ''}`)
        }
        if (i.action === 'switch' || i.action === 'close') {
          if (!i.tab_id) throw new Error('tab_id is required')
          const tab = browser.panelTabs.find((t) => t.id === i.tab_id)
          if (!tab) throw new Error(`No tab ${i.tab_id}. Call browser_tabs with action=list.`)
          if (i.action === 'close') {
            await browser.closeTab(i.tab_id)
            return text(`Closed ${i.tab_id}.`)
          }
          await browser.switchTab(i.tab_id)
          return text(tab.kind === 'web' ? `Switched to ${i.tab_id}.\n\n${await snapshotText()}` : `Switched to ${i.tab_id}.`)
        }
        const lines = browser.panelTabs.map(
          (t) => `${t.id}${t.active ? ' (active)' : ''} [${t.kind === 'im' ? 'IM' : t.kind === 'new' ? 'new tab' : t.kind === 'deck' ? 'PPT update' : 'web'}] ${t.title || '(untitled)'} ${t.url}`
        )
        return text(lines.join('\n') || 'No tabs open.')
      }
    }),
    defineTool({
      name: 'browser_filled_fields',
      group: 'browser',
      description:
        'Fill-only mode: list the fields you filled on the current page with the values they hold now (they are ' +
        'outlined for the user). Call it when you finish filling a form, then tell the user what you filled and ' +
        'what you were unsure of. The user reviews and submits.',
      schema: z.object({}),
      describe: () => '列出已填字段',
      run: async () => {
        if (!browser.fillOnly()) return text('Fill-only mode is off; nothing is tracked.')
        const f = await browser.filledFields()
        if (!f.fields.length) return text(`No fields filled on ${f.url}.`)
        const lines = f.fields.map(
          (x) => `- ${x.role} "${x.name}" [ref=${x.ref}]: ${x.value === null ? '(no longer on the page)' : `"${x.value}"`}`
        )
        return text(`Filled on ${f.title || f.url}:\n${lines.join('\n')}\nNothing was submitted.`)
      }
    }),
    defineTool({
      name: 'browser_wait',
      group: 'browser',
      description: 'Wait for the page to settle, up to 30 seconds.',
      schema: z.object({ seconds: z.number().min(0.1).max(30) }),
      describe: (i) => `等待 ${i.seconds}s`,
      run: async (i, ctx) => {
        await sleep(i.seconds * 1000, ctx.signal)
        return text('Waited.')
      }
    })
  ]
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Stopped'))
    const t = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new Error('Stopped'))
      },
      { once: true }
    )
  })
}
