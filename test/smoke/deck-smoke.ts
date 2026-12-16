// Drives the deck panel in Electron: pick files, analyze, fix a blocked item, save, check the new file.
// Usage: electron deck-smoke.cjs <dir with deck-ui.cjs and styles.css> <pptx> <data...>
import { app, BrowserWindow } from 'electron'
import { copyFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const [dir, pptx, ...data] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
let pass = 0
let fail = 0
const ok = (name: string, cond: boolean, extra = ''): void => {
  if (cond) pass++
  else fail++
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
}

app.whenReady().then(async () => {
  const work = join(dir, 'work.pptx')
  await copyFile(pptx, work)
  await writeFile(
    join(dir, 'deck.html'),
    `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"></head><body><div id="root"></div><script>require('./deck-ui.cjs')</script></body></html>`
  )
  const win = new BrowserWindow({ width: 600, height: 1500, show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } })
  const qs = new URLSearchParams([['pptx', work], ...data.map((d) => ['data', d] as [string, string])])
  await win.loadFile(join(dir, 'deck.html'), { search: qs.toString() })
  const js = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code)
  const wait = async (cond: string, ms = 8000): Promise<boolean> => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (await js<boolean>(`!!(${cond})`)) return true
      await new Promise((r) => setTimeout(r, 80))
    }
    return false
  }
  const click = (label: string): Promise<boolean> =>
    js(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)}) && !x.disabled); if (b) b.click(); return !!b })()`)
  const shot = async (name: string): Promise<void> => {
    const h = await js<number>('document.querySelector(".deck-inner").scrollHeight + 50')
    win.setSize(600, Math.min(4000, h))
    await new Promise((r) => setTimeout(r, 250))
    await writeFile(join(dir, name), (await win.webContents.capturePage()).toPNG())
  }
  try {
    ok('panel renders', await wait('document.querySelector(".deck-title")'))
    await click('选 .pptx')
    await click('选 .csv')
    await wait('[...document.querySelectorAll(".deck-file")].length > 0')
    ok('analyze enabled after picking files', await click('分析'))
    ok('analysis shows', await wait('document.querySelector(".g-gate")'))
    const head = await js<string>('document.querySelector(".g-gate-head").textContent')
    const blocked = head.includes('要先处理')
    console.log('gate:', head)
    await shot('deck-1.png')
    if (blocked) {
      ok('save is disabled while blocked', await js<boolean>(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '另存为新 PPT').disabled`))
      // Fix: take the suggested wording, or remove the second data file.
      if (await click('改词')) ok('word fix applied', await wait('document.querySelector(".g-gate.ok")'))
      else if (await click('摘除')) ok('removing a data file clears the conflict', await wait('document.querySelector(".g-gate.ok")'))
    }
    // Keep one value as it was, then undo.
    const before = await js<number>('document.querySelectorAll(".deck-status.kept").length')
    await click('退回原值')
    ok('a value can be kept', await wait(`document.querySelectorAll(".deck-status.kept").length === ${before + 1}`))
    await click('用新值')
    ok('and restored', await wait(`document.querySelectorAll(".deck-status.kept").length === ${before}`))
    ok('sources shown for a blocked or focused item', await js<boolean>(`([...document.querySelectorAll('.deck-slot-head')].find((h) => h.querySelector('.deck-label').textContent === '周总收入').click(), true)`) && (await wait('document.querySelector(".deck-source")')))
    await shot('deck-2.png')
    ok('save enabled', await click('另存为新 PPT'))
    ok('saved banner', await wait('document.querySelector(".g-banner.ok")'))
    const banner = await js<string>('document.querySelector(".g-banner.ok").textContent')
    console.log('banner:', banner)
    ok('read-back verified, original untouched', /核对 (\d+)\/\1 处改动，其他页没动。原文件没改/.test(banner))
    const out = await js<string[]>('window.deckWritten')
    ok('new file next to original, not over it', out.length === 1 && out[0] !== work && out[0].startsWith(dir), out[0])
    await shot('deck-3.png')
  } catch (e) {
    ok('no exception', false, String(e))
  }
  console.log(`${pass}/${pass + fail} passed`)
  app.exit(fail ? 1 : 0)
})
