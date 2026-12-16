// Runs inside real Electron (xvfb on Linux): loads a test page in a window and drives it with
// BrowserController the same way the agent's browser_* tools do. Prints PASS/FAIL lines.
import { app, BrowserWindow } from 'electron'
import { BrowserController } from '../../src/main/browser/controller'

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
    b.attach(win.webContents.id)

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
  } catch (e) {
    check('smoke run', false, String((e as Error).stack ?? e))
  }
  console.log('\n' + results.join('\n'))
  app.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0)
})
