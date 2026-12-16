// Drives the SOP panel in Electron: summarize, fix the items that fail, save, reuse, delete.
// Usage: electron sop-smoke.cjs <dir with sop-ui.cjs and styles.css> <empty SOP folder>
import { app, BrowserWindow } from 'electron'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const [dir, sopDir] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
let pass = 0
let fail = 0
const ok = (name: string, cond: boolean, extra = ''): void => {
  if (cond) pass++
  else fail++
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
}

app.whenReady().then(async () => {
  await writeFile(
    join(dir, 'sop.html'),
    `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"></head><body><div id="root"></div><script>require('./sop-ui.cjs')</script></body></html>`
  )
  const win = new BrowserWindow({ width: 600, height: 1500, show: false, webPreferences: { nodeIntegration: true, contextIsolation: false } })
  await win.loadFile(join(dir, 'sop.html'), { search: new URLSearchParams({ dir: sopDir }).toString() })
  const js = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code)
  const wait = async (cond: string, ms = 6000): Promise<boolean> => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (await js<boolean>(`!!(${cond})`)) return true
      await new Promise((r) => setTimeout(r, 80))
    }
    return false
  }
  const click = (label: string, scope = 'document'): Promise<boolean> =>
    js(`(() => { const b = [...${scope}.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)}) && !x.disabled); if (b) b.click(); return !!b })()`)
  const shot = async (name: string): Promise<void> => {
    const h = await js<number>('document.querySelector(".deck-inner").scrollHeight + 50')
    win.setSize(600, Math.min(4000, h))
    await new Promise((r) => setTimeout(r, 250))
    await writeFile(join(dir, name), (await win.webContents.capturePage()).toPNG())
  }
  try {
    ok('panel renders with an empty library', await wait('document.querySelector(".sop-lib") && document.body.textContent.includes("还没有 SOP")'))
    ok('summarize starts', await click('总结成 SOP', 'document.querySelector(".deck-inputs")'))
    ok('draft shows', await wait('document.querySelector(".g-gate")'))
    const read = await js<string>('document.querySelector(".g-read").textContent')
    ok('says what was read', read.includes('只读了「更新周报变现效率页」') && read.includes('PPT 更新'), read)
    ok('gate blocks the two bad items', await js<boolean>('document.querySelector(".g-gate.bad") && document.querySelector(".g-gate-head").textContent.includes("2 处")'))
    ok('save is disabled', await js<boolean>(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '存成 SOP').disabled`))
    ok('the PPT formulas are listed', await js<boolean>('document.body.textContent.includes("sum(IAP_Revenue)") && document.body.textContent.includes("weekly.pptx")'))
    // Open a source.
    await js(`[...document.querySelectorAll('.g-chip')].find((c) => c.textContent === 'R2').click()`)
    ok('a source opens with the record text', await wait('document.querySelector(".sop-ref") && document.querySelector(".sop-ref").textContent.includes("browser_navigate")'))
    await shot('sop-1.png')
    // Drop the pitfall that cites nothing real.
    await js(`(() => { const c = document.getElementById('sop-item-pitfalls-1'); [...c.querySelectorAll('button')].find((b) => b.textContent === '去掉').click() })()`)
    ok('removing an item rechecks', await wait('document.querySelector(".g-gate-head").textContent.includes("1 处")'))
    // Rewrite the check in the user's own words.
    await js(`(() => { const c = document.getElementById('sop-item-checks-1'); [...c.querySelectorAll('button')].find((b) => b.textContent === '改').click() })()`)
    await wait('document.querySelector("#sop-item-checks-1 textarea")')
    await js(`(() => { const t = document.querySelector('#sop-item-checks-1 textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, '收入要和后台总数核对'); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await click('好', 'document.getElementById("sop-item-checks-1")')
    ok("an edited item counts as the user's and passes", await wait('document.querySelector(".g-gate.ok") && document.querySelector("#sop-item-checks-1 .sop-mine")'))
    ok('save enabled', await click('存成 SOP'))
    ok('saved banner', await wait('document.querySelector(".g-banner.ok") && document.body.textContent.includes("已存为")'))
    const files = await readdir(sopDir)
    ok('one Markdown file written', files.length === 1 && files[0] === '周报变现效率页更新.md', files.join(','))
    const md = files[0] ? await readFile(join(sopDir, files[0]), 'utf8') : ''
    ok("file has steps, the user's check, sources and formulas", md.includes('1. 打开周报后台导出数据 （出处 R2）') && md.includes('- [ ] 收入要和后台总数核对 （你写的）') && md.includes('## 出处') && md.includes('wren-deck'))
    ok('file has no dropped item', !md.includes('不要改原文件'))
    ok('library lists it', await wait('document.querySelectorAll(".sop-entry").length === 1'))
    await shot('sop-2.png')
    await click('按 SOP 做', 'document.querySelector(".sop-entry")')
    ok('按 SOP 做 hands the file over', await wait('window.sopUsed.length === 1 && window.sopUsed[0].startsWith("周报变现效率页更新|")'))
    // The composer offers it when the user types a trigger.
    await js(`(() => { const t = document.querySelector('#composer textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, '今天要更新周报了'); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    ok('composer offers the SOP', await wait('document.querySelector(".sop-chip") && document.querySelector(".sop-chip").textContent.includes("周报变现效率页更新")'))
    await js(`document.querySelector('.sop-chip-use').click()`)
    ok('choosing it attaches the file, nothing is sent', await wait('!document.querySelector(".sop-chip") && document.querySelector("#composer").textContent.includes("SOP：周报变现效率页更新")'))
    await js(`(() => { const t = document.querySelector('#composer textarea'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(t, '帮我订机票'); t.dispatchEvent(new Event('input', { bubbles: true })) })()`)
    await new Promise((r) => setTimeout(r, 700))
    ok('no hint for an unrelated task', await js<boolean>('!document.querySelector(".sop-chip")'))
    // Delete asks once more.
    await js(`document.querySelector('.sop-entry button[title="删除这个 SOP 文件"]').click()`)
    ok('delete asks to confirm', await wait('document.body.textContent.includes("确认删除文件")'))
    await click('确认删除文件')
    ok('deleted', await wait('document.querySelectorAll(".sop-entry").length === 0'))
    ok('file gone', (await readdir(sopDir)).length === 0)
  } catch (e) {
    ok('no exception', false, String(e))
  }
  console.log(`\n${pass} passed, ${fail} failed`)
  app.exit(fail ? 1 : 0)
})
