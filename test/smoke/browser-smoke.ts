// Runs inside real Electron (xvfb on Linux): loads a test page in a window and drives it with
// BrowserController the same way the agent's browser_* tools do. Prints PASS/FAIL lines.
import { app, BrowserWindow } from 'electron'
import { BrowserController } from '../../src/main/browser/controller'
import { ImHub } from '../../src/main/im/hub'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ImSnapshot } from '../../src/shared/types'

// A page shaped like WhatsApp Web's chat view (the parts the WhatsApp extension reads).
const WA = `<!doctype html><html><head><title>WhatsApp</title></head><body>
<div id="main">
  <header><span dir="auto" title="Maya Chen">Maya Chen</span></header>
  <div id="list">
    <div role="row"><div class="message-in"><div class="copyable-text" data-pre-plain-text="[09:12, 12/16/2026] Maya Chen: "><span class="selectable-text"><span>Hi Rex, are we still on for Friday?</span></span></div></div></div>
    <div role="row"><div class="message-out"><div class="copyable-text" data-pre-plain-text="[09:15, 12/16/2026] Rex: "><span class="selectable-text"><span>Yes, 3pm works.</span></span></div></div></div>
  </div>
  <footer><div contenteditable="true" role="textbox" id="box"></div></footer>
</div>
<script>
  window.sent = []
  document.getElementById('box').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); window.sent.push(e.target.innerText) }
  })
  window.addIncoming = (t) => {
    const row = document.createElement('div'); row.setAttribute('role','row')
    row.innerHTML = '<div class="message-in"><div class="copyable-text" data-pre-plain-text="[09:20, 12/16/2026] Maya Chen: "><span class="selectable-text"><span></span></span></div></div>'
    row.querySelector('span span').textContent = t
    document.getElementById('list').appendChild(row)
  }
</script></body></html>`

// A chat app no extension knows: read by the generic heuristics.
const GENERIC = `<!doctype html><html><head><title>Team chat</title></head><body>
<header><h1>Project Kite</h1></header>
<main><ul class="messages">
  <li class="message"><b class="author">Ana</b><p class="body">Can you send the deck today?</p></li>
  <li class="message"><b class="author">Ben</b><p class="body">I need the numbers by noon.</p></li>
</ul></main>
<footer><textarea placeholder="Message #kite"></textarea></footer>
</body></html>`

const PAGE = `<!doctype html><html><head><title>Wren smoke</title></head><body>
<h1>Checkout</h1>
<nav><a href="#about">About us</a></nav>
<label for="q">Search</label><input id="q" placeholder="Find products">
<button id="go" onclick="document.getElementById('out').textContent='clicked:'+document.getElementById('q').value">Go</button>
<select id="size"><option>S</option><option>M</option><option>L</option></select>
<div id="out">idle</div>
<div style="height:3000px"></div><p id="bottom">Bottom text</p>
</body></html>`

const results: string[] = []
const check = (name: string, ok: boolean, detail = ''): void => {
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ width: 1000, height: 800, show: true, webPreferences: { sandbox: true, contextIsolation: true } })
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE))
    const b = new BrowserController()
    b.attach('t1', win.webContents.id)

    const snap = await b.snapshot()
    check('snapshot has heading', /heading\[1\] "Checkout"/.test(snap.snapshot), '')
    const input = /textbox "Search"[^\n]*\[ref=(e\d+)\]/.exec(snap.snapshot) ?? /textbox[^\n]*\[ref=(e\d+)\]/.exec(snap.snapshot)
    const button = /button "Go" \[ref=(e\d+)\]/.exec(snap.snapshot)
    const select = /combobox[^\n]*\[ref=(e\d+)\]/.exec(snap.snapshot)
    check('snapshot finds input, button, select', !!input && !!button && !!select, snap.snapshot.split('\n').slice(0, 14).join(' | '))

    if (input && button) {
      await b.type(input[1], '雨伞 umbrella')
      await b.click(button[1])
      await new Promise((r) => setTimeout(r, 200))
      const out = await win.webContents.executeJavaScript("document.getElementById('out').textContent")
      check('type + click with trusted input events', out === 'clicked:雨伞 umbrella', String(out))
    }
    if (select) {
      await b.selectOption(select[1], ['L'])
      const v = await win.webContents.executeJavaScript("document.getElementById('size').value")
      check('select option', v === 'L', String(v))
    }
    await b.pressKey('ctrl+a')
    check('press key combo', true)

    await b.scroll('down', 30)
    const y = await win.webContents.executeJavaScript('window.scrollY')
    check('scroll', y > 1000, `scrollY=${y}`)

    const text = await b.pageText()
    check('page text', text.text.includes('Bottom text') && text.title === 'Wren smoke')

    const shot = await b.screenshot()
    check('screenshot', shot.data.length > 1000, `${shot.data.length} base64 chars`)

    // Element picker: start it, then click the button like a user would.
    await win.webContents.executeJavaScript('window.scrollTo(0,0)')
    const picking = b.pick()
    await new Promise((r) => setTimeout(r, 300))
    const rect = await win.webContents.executeJavaScript(
      "(()=>{const r=document.getElementById('go').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()"
    )
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(rect.x), y: Math.round(rect.y) })
    await new Promise((r) => setTimeout(r, 100))
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(rect.x), y: Math.round(rect.y), button: 'left', clickCount: 1 })
    win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(rect.x), y: Math.round(rect.y), button: 'left', clickCount: 1 })
    const picked = await Promise.race([picking, new Promise<null>((r) => setTimeout(() => r(null), 4000))])
    check(
      'element picker returns the clicked element',
      !!picked && picked.kind === 'element' && picked.tag === 'button' && picked.name === 'Go',
      picked && picked.kind === 'element' ? `${picked.tag} "${picked.name}" ${picked.selector} image=${!!picked.image}` : 'nothing picked'
    )

    // ---- IM: live reading and inserting a draft (never sending) ----
    const hub = new ImHub(join(tmpdir(), `wren-im-${Date.now()}.json`))
    await hub.init()
    const wa = new BrowserWindow({ width: 900, height: 700, show: true, webPreferences: { sandbox: true, contextIsolation: true } })
    await wa.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(WA))
    const snaps: ImSnapshot[] = []
    const incoming: ImSnapshot[] = []
    hub.on('snapshot', (x: ImSnapshot) => snaps.push(x))
    hub.on('incoming', (x: ImSnapshot) => incoming.push(x))
    hub.attach('im1', 'whatsapp', wa.webContents.id)
    await new Promise((r) => setTimeout(r, 1800))
    const first = await hub.snapshot('im1')
    check(
      'IM reads chat title and messages',
      !!first && first.chatTitle === 'Maya Chen' && first.messages.length === 2,
      JSON.stringify(first && { t: first.chatTitle, m: first.messages, input: first.inputFound })
    )
    check(
      'IM tells incoming from outgoing',
      !!first && first.messages[0].direction === 'in' && first.messages[0].sender === 'Maya Chen' && first.messages[1].direction === 'out',
      ''
    )
    hub.setAutoSuggest('im1', true)
    await wa.webContents.executeJavaScript("addIncoming('Could you bring the contract?')")
    await new Promise((r) => setTimeout(r, 2000))
    const last = snaps.at(-1)
    check('IM sees a new message live', !!last && last.messages.at(-1)?.text === 'Could you bring the contract?', `${snaps.length} snapshots`)
    check('IM raises incoming for auto-suggest', incoming.length === 1, `${incoming.length} incoming events`)

    await hub.insert('Sure, I will bring it.\nSee you Friday!', { tabId: 'im1' })
    const box = await wa.webContents.executeJavaScript("document.getElementById('box').innerText")
    const sent = await wa.webContents.executeJavaScript('window.sent.length')
    check('IM inserts a two-line draft into the input', /Sure, I will bring it\.\s*\n\s*See you Friday!/.test(String(box)), JSON.stringify(box))
    check('IM insert never sends', sent === 0, `sent=${sent}`)

    const gen = new BrowserWindow({ width: 900, height: 700, show: true, webPreferences: { sandbox: true, contextIsolation: true } })
    await gen.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(GENERIC))
    hub.attach('im2', 'feishu', gen.webContents.id)
    await new Promise((r) => setTimeout(r, 1500))
    const g = await hub.snapshot('im2')
    check(
      'IM generic reader finds messages and input',
      !!g && g.messages.some((m) => m.text.includes('send the deck')) && g.inputFound,
      JSON.stringify(g && { t: g.chatTitle, m: g.messages, input: g.inputFound, e: g.error })
    )
    await hub.insert('On it, sending by 11.', { tabId: 'im2' })
    const ta = await gen.webContents.executeJavaScript("document.querySelector('textarea').value")
    check('IM generic insert into a textarea', ta === 'On it, sending by 11.', JSON.stringify(ta))
    hub.stop()
  } catch (e) {
    check('smoke run', false, String((e as Error).stack ?? e))
  }
  console.log('\n' + results.join('\n'))
  app.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0)
})
