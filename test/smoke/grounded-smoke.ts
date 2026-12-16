// Runs inside real Electron (xvfb on Linux): a Slack-shaped chat page, a knowledge folder with a
// Markdown file and a Word file, and the whole 有据回复 chain with a scripted model. PASS/FAIL lines.
import { app, BrowserWindow } from 'electron'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { ImHub } from '../../src/main/im/hub'
import { KnowledgeBase } from '../../src/main/knowledge/base'
import { GroundedMetrics } from '../../src/main/grounded/metrics'
import { GroundedService, InsertBlocked } from '../../src/main/grounded/service'
import type { Provider, TurnInput } from '../../src/main/agent/providers/types'

const CHAT = (title: string): string => `<!doctype html><html><head><title>Slack</title></head><body>
<header><h1 id="title">${title}</h1></header>
<main><ul class="messages">
  <li class="message"><b class="author">Maya</b><p class="body">你好，我想问下售后</p></li>
  <li class="message"><b class="author">Maya</b><p class="body">我上周买的耳机，签收 10 天了，还能退款吗？</p></li>
</ul></main>
<footer><textarea id="box" placeholder="Message"></textarea></footer>
<script>
  window.sent = []
  document.getElementById('box').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); window.sent.push(e.target.value) } })
</script></body></html>`

function zip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = []
  const central: Buffer[] = []
  let off = 0
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content)
    const data = deflateRawSync(raw)
    const n = Buffer.from(name)
    const l = Buffer.alloc(30)
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(crc32(raw), 14)
    l.writeUInt32LE(data.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(n.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc32(raw), 16)
    c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42)
    parts.push(l, n, data); central.push(c, n); off += 30 + n.length + data.length
  }
  const cd = Buffer.concat(central)
  const e = Buffer.alloc(22)
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(central.length / 2, 8); e.writeUInt16LE(central.length / 2, 10)
  e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16)
  return Buffer.concat([...parts, cd, e])
}

const results: string[] = []
const check = (name: string, ok: boolean, detail = ''): void => {
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

app.whenReady().then(async () => {
  try {
    const dir = mkdtempSync(join(tmpdir(), 'wren-kb-'))
    writeFileSync(join(dir, '退款政策.md'), '# 退款政策\n\n签收后 7 天内可以无理由退款，运费由买家承担。\n\n# 发货\n\n下单后 48 小时内发货。\n')
    writeFileSync(
      join(dir, '2026新版.docx'),
      zip({ 'word/document.xml': '<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>退款期限调整</w:t></w:r></w:p><w:p><w:r><w:t>自 12 月起，签收后 15 天内可以无理由退款。</w:t></w:r></w:p></w:body></w:document>' })
    )
    writeFileSync(join(dir, '合同.pdf'), '%PDF-1.4')

    const kb = new KnowledgeBase(join(dir, '..', `wren-kb-${Date.now()}.json`))
    await kb.init()
    const folder = await kb.add(dir)
    const read = await kb.refresh(folder.id)
    check('knowledge folder reads md and docx, skips pdf', read?.stats?.files === 2 && read.stats.skipped === 1, JSON.stringify(read?.stats))
    const hits = await kb.search('签收 10 天了，还能退款吗')
    check('search finds both refund passages', hits.length >= 2 && hits.slice(0, 2).every((h) => /退款/.test(h.text)), hits.map((h) => `${h.relPath}:${h.lineStart}`).join(', '))

    const hub = new ImHub(join(tmpdir(), `wren-im-${Date.now()}.json`))
    await hub.init()
    const win = new BrowserWindow({ width: 900, height: 700, show: true, webPreferences: { sandbox: true, contextIsolation: true } })
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(CHAT('#support')))
    hub.attach('im1', 'feishu', win.webContents.id)
    await wait(1800)

    // The scripted model: first picks the new rule only, then (after the old file is removed) the same.
    const seen: TurnInput[] = []
    const answers = [
      { draft: '可以的，签收后 15 天内都能无理由退款。', claims: [{ text: '签收后 15 天内都能无理由退款', sources: ['S1'] }], missing: [], conflicts: [] }
    ]
    const provider = (): Provider => ({
      kind: 'anthropic',
      model: 'scripted',
      computerForm: 'single',
      async runTurn(input) {
        seen.push(input)
        const text = (input.history[0].parts[0] as { text: string }).text
        // Find which S id holds the 15-day passage, the way a model would read the prompt.
        const id = text.match(/(S\d+) [^\n]*\n[^\n]*15 天/)?.[1] ?? 'S1'
        const a = structuredClone(answers[0])
        a.claims[0].sources = [id]
        return { parts: [{ type: 'text', text: JSON.stringify(a) }], stopReason: 'end_turn', meta: {} as never }
      }
    })
    const svc = new GroundedService({ im: hub, knowledge: kb, provider, metrics: new GroundedMetrics() })

    const d1 = await svc.generate({ tabId: 'im1' })
    check('draft lists chat and file sources', d1.sources.some((s) => s.kind === 'chat') && d1.sources.filter((s) => s.kind === 'file').length >= 2, d1.sources.map((s) => `${s.id}:${s.label}`).join(' | '))
    check('conflicting sources block the draft', !d1.gate.ok && d1.gate.issues.some((x) => x.rule === 'conflict' && x.level === 'block'), d1.gate.issues.map((x) => x.text).join(' / '))

    const old = d1.sources.find((s) => s.kind === 'file' && /7 天/.test(s.excerpt))!
    const d2 = await svc.generate({ tabId: 'im1', fromDraftId: d1.id, removedSources: [old.id] })
    check('after removing the old rule the draft passes', d2.gate.ok, d2.gate.issues.map((x) => x.text).join(' / '))

    const r = await svc.insert(d2.id, d2.draft)
    const box1 = await win.webContents.executeJavaScript("document.getElementById('box').value")
    const sent1 = await win.webContents.executeJavaScript('window.sent.length')
    check('insert puts the draft in the input', r.status === 'ok' && box1 === d2.draft, JSON.stringify(box1))
    check('insert never sends', sent1 === 0, `sent=${sent1}`)

    // The user takes over: types their own words. A new draft must not overwrite them silently.
    await win.webContents.executeJavaScript("document.getElementById('box').value = '我自己来写'")
    const d3 = await svc.generate({ tabId: 'im1', fromDraftId: d2.id })
    const blocked = await svc.insert(d3.id, d3.draft).catch((e) => e)
    check('user text in the box asks first', blocked instanceof InsertBlocked && blocked.check.status === 'taken-over', blocked?.check?.text ?? String(blocked))
    const box2 = await win.webContents.executeJavaScript("document.getElementById('box').value")
    check('declining leaves the box alone', box2 === '我自己来写', JSON.stringify(box2))
    await svc.insert(d3.id, d3.draft, { mode: 'append' })
    const box3 = String(await win.webContents.executeJavaScript("document.getElementById('box').value"))
    check('continuing with "append" keeps the user text', box3.startsWith('我自己来写') && box3.includes(d3.draft), JSON.stringify(box3))

    // Switch chats after generating.
    const d4 = await svc.generate({ tabId: 'im1', fromDraftId: d3.id })
    await win.webContents.executeJavaScript("document.getElementById('title').textContent = '#random'; document.querySelectorAll('.body').forEach((b, i) => b.textContent = i ? '中午吃什么' : '大家好'); document.querySelectorAll('.author').forEach((a) => a.textContent = 'Leo')")
    await wait(1500)
    const sw = await svc.insert(d4.id, d4.draft, { mode: 'replace', allowNewMessages: true }).catch((e) => e)
    check('a switched chat is refused even when forced', sw instanceof InsertBlocked && sw.check.status === 'switched', sw?.check?.text ?? String(sw))
    const box4 = String(await win.webContents.executeJavaScript("document.getElementById('box').value"))
    check('refused insert changed nothing', box4 === box3, JSON.stringify(box4))

    const rv = await hub.reveal('im1', '中午吃什么')
    check('a chat source can jump back to its message', rv === true)
    check('model saw no removed source text', !(seen[1].history[0].parts[0] as { text: string }).text.includes('7 天内'))
    win.destroy()
  } catch (err) {
    check('smoke run', false, String((err as Error)?.stack ?? err))
  }
  console.log(results.join('\n'))
  console.log(`${results.filter((r) => r.startsWith('PASS')).length}/${results.length} passed`)
  app.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0)
})
