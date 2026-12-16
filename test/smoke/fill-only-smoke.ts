// Runs inside real Electron (xvfb on Linux): checks browser fill-only mode against a real Chromium page
// whose form counts submissions. Prints PASS/FAIL lines.
import { app, BrowserWindow } from 'electron'
import { BrowserController } from '../../src/main/browser/controller'

const PAGE = `<!doctype html><html><head><title>Admin</title></head><body>
<h1>客户资料审核</h1>
<form id="f">
  <label for="name">客户姓名</label><input id="name">
  <label for="tier">等级</label><select id="tier"><option>普通</option><option>VIP</option></select>
  <button type="button" id="more" onclick="window.moreClicks = (window.moreClicks || 0) + 1">展开详情</button>
  <button id="go">提交审核</button>
</form>
<script>
  window.submitted = 0
  document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault(); window.submitted++ })
</script></body></html>`

const results: string[] = []
function check(name: string, ok: boolean, detail = ''): void {
  results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
const rejects = async (p: Promise<unknown>, re: RegExp): Promise<boolean> => p.then(() => false, (e: Error) => re.test(e.message))

app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ width: 900, height: 700, show: true })
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PAGE))
    const b = new BrowserController()
    b.attach('t1', win.webContents.id)
    let fillOnly = true
    b.fillOnly = () => fillOnly
    const js = (s: string): Promise<unknown> => win.webContents.executeJavaScript(s)
    const ref = async (id: string): Promise<string> => {
      await b.snapshot()
      return String(await js(`document.getElementById('${id}').getAttribute('data-wren-ref')`))
    }

    const snap = (await b.snapshot()).snapshot
    check('snapshot marks the submit button', /"提交审核".*\[submit: left to the user\]/.test(snap))
    const typed = await b.type(await ref('name'), '张三', { submit: true })
    check('type fills the field without Enter', (await js(`document.getElementById('name').value`)) === '张三' && /Did not press Enter/.test(typed))
    check('Enter is refused', await rejects(b.pressKey('Enter'), /Enter can submit/))
    check('submit click is refused', await rejects(b.click(await ref('go')), /Did not click/))
    await b.selectOption(await ref('tier'), ['VIP'])
    const clicked = await b.click(await ref('more'))
    check('other buttons still click', (await js('window.moreClicks')) === 1, `${clicked} more=${await js('window.moreClicks')}`)
    check('nothing was submitted', (await js('window.submitted')) === 0, `submitted=${await js('window.submitted')}`)
    const f = await b.filledFields()
    check('filled fields are listed', JSON.stringify(f.fields.map((x) => [x.name, x.value])) === JSON.stringify([['客户姓名', '张三'], ['等级', 'VIP']]), JSON.stringify(f.fields))
    check('filled fields are outlined', String(await js(`getComputedStyle(document.getElementById('name')).outlineColor`)) === 'rgb(245, 158, 11)')

    fillOnly = false
    await b.click(await ref('go'))
    check('with the mode off, the same click submits', (await js('window.submitted')) === 1)
  } catch (e) {
    check('smoke run', false, String((e as Error).stack ?? e))
  }
  console.log('\n' + results.join('\n'))
  app.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0)
})
