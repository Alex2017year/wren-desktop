// Runs inside real Electron on a Linux X11 desktop (e.g. Xvfb + a window manager): drives gedit
// through LinuxHelper, ScreenCapturer and ComputerDriver the way the computer tools and the voice
// executor do, and prints PASS/FAIL lines plus per-step timings.
import { app, screen } from 'electron'
import { LinuxHelper } from '../../src/main/computer/linux/linuxHelper'
import { ScreenCapturer } from '../../src/main/computer/screen'
import { ComputerDriver } from '../../src/main/computer/driver'
import { formatAXTree } from '../../src/main/computer/axFormat'
import type { AXTree } from '../../src/main/computer/desktopHelper'

let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}
async function timed<T>(label: string, f: () => Promise<T>): Promise<T> {
  const t = Date.now()
  try {
    return await f()
  } finally {
    console.log(`TIME ${label} ${Date.now() - t}ms`)
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

app.whenReady().then(async () => {
  const extraApps = process.env.WREN_TEST_APPDIR
  const helper = new LinuxHelper({
    scale: () => screen.getPrimaryDisplay().scaleFactor,
    ...(extraApps ? { appDirs: [extraApps, '/usr/share/applications'] } : {})
  })
  check('helper available', helper.available, helper.available ? '' : helper.unavailableReason())
  const capturer = new ScreenCapturer(() => 1280)
  const driver = new ComputerDriver(helper, capturer, { agentMouseStart: () => {}, agentMouseEnd: () => {} })
  const signal = new AbortController().signal
  try {
    const perms = await helper.call<{ accessibility: boolean; screenRecording: boolean }>('permissions')
    check('permissions', perms.accessibility && perms.screenRecording, JSON.stringify(perms))

    const opened = await timed('open_app gedit', () => helper.call<{ name: string }>('open_app', { app: 'TextEdit' }, 15000))
    check('open_app maps TextEdit to a Linux editor', /gedit|text/i.test(opened.name), JSON.stringify(opened))
    await sleep(600)
    const front = await helper.call<{ app: string; title: string }>('front')
    check('front window is the editor', /gedit/i.test(front.app + front.title), JSON.stringify(front))

    const apps = await helper.call<Array<{ name: string; active: boolean }>>('apps')
    check('apps lists the editor as active', apps.some((a) => /gedit|text editor/i.test(a.name) && a.active), JSON.stringify(apps))

    const shot = await timed('screenshot', () => driver.run('screenshot', {}, signal))
    const img = shot[0].type === 'image' ? shot[0].image : null
    check('screenshot returns a JPEG', !!img && img.data.length > 10000, img ? `${Math.round(img.data.length / 1024)} KB base64` : '')

    const tree = await timed('ax_tree', () => helper.call<AXTree>('ax_tree', { maxDepth: 30, maxNodes: 600 }, 15000))
    const text = formatAXTree(tree, capturer.geometry())
    check('ax_tree finds the editor window', tree.nodes.some((n) => n.role === 'AXWindow'), `${tree.nodes.length} nodes`)
    const area = tree.nodes.find((n) => n.role === 'AXTextArea' || n.role === 'AXTextField')
    check('ax_tree finds the text area', !!area, area ? area.ref : text.slice(0, 400))
    const raw = formatAXTree(tree, capturer.geometry(), { prune: false })
    console.log(`AXTREE gedit nodes=${tree.nodes.length} chars raw=${raw.length} pruned=${text.length} lines raw=${raw.split('\n').length} pruned=${text.split('\n').length}`)

    if (area) {
      await timed('ax_action focus', () => helper.call('ax_action', { ref: area.ref, action: 'focus' }))
    }
    await timed('type', () => driver.run('type', { text: 'hello from wren 你好' }, signal))
    await timed('key ctrl+a', () => driver.run('key', { text: 'cmd+a' }, signal))
    await driver.run('type', { text: 'line one\nline two' }, signal)
    const tree2 = await helper.call<AXTree>('ax_tree', { maxDepth: 30, maxNodes: 600 }, 15000)
    const area2 = tree2.nodes.find((n) => n.role === 'AXTextArea' || n.role === 'AXTextField')
    if (!area2 || !/line one/.test(area2.value ?? '')) console.log(formatAXTree(tree2, capturer.geometry()))
    check('typing (cmd mapped to ctrl) replaced the text', !!area2 && /line one\nline two/.test(area2.value ?? ''), JSON.stringify(area2?.value))

    if (area2) {
      await helper.call('ax_action', { ref: area2.ref, action: 'set_value', value: 'set by AT-SPI' })
      const t3 = await helper.call<AXTree>('ax_tree', { maxDepth: 30, maxNodes: 600 }, 15000)
      check('ax_action set_value', t3.nodes.some((n) => n.value === 'set by AT-SPI'))
    }

    const g = capturer.geometry()
    const center: [number, number] = [Math.round(g.width / 2), Math.round(g.height / 2)]
    await timed('left_click', () => driver.run('left_click', { coordinate: center }, signal))
    const pos = await driver.run('cursor_position', {}, signal)
    const posText = pos[0].type === 'text' ? pos[0].text : ''
    const m = /X=(\d+),Y=(\d+)/.exec(posText)
    check('click lands where asked', !!m && Math.abs(+m[1] - center[0]) <= 2 && Math.abs(+m[2] - center[1]) <= 2, posText)
    await timed('scroll', () => driver.run('scroll', { coordinate: center, scroll_direction: 'down', scroll_amount: 3 }, signal))
    await timed('drag', () => driver.run('left_click_drag', { start_coordinate: center, coordinate: [center[0] + 80, center[1] + 40] }, signal))
    check('drag/scroll ran', true)

    // Takeover: a pointer move the agent did not make is reported.
    let tookOver = false
    helper.on('input', (e) => { if (e.event === 'user_input') tookOver = true })
    await helper.watchInput()
    await sleep(500)
    const { execFileSync } = await import('node:child_process')
    execFileSync('xdotool', ['mousemove', '50', '50'])
    await sleep(800)
    check('user pointer move is noticed (takeover)', tookOver)

    await helper.call('key', { combo: 'ctrl+z' }) // leave the buffer as found

    if (extraApps) {
      // An Electron app (stands in for Lark/Slack): started by Wren, it must expose its web content.
      await timed('open_app electron', () => helper.call('open_app', { app: 'Fake Lark' }, 20000))
      await sleep(2500)
      const et = await helper.call<AXTree>('ax_tree', { app: 'electron', maxDepth: 40, maxNodes: 600 }, 15000)
      const eRaw = formatAXTree(et, capturer.geometry(), { prune: false })
      const ePruned = formatAXTree(et, capturer.geometry())
      console.log(`AXTREE electron nodes=${et.nodes.length} chars raw=${eRaw.length} pruned=${ePruned.length} lines raw=${eRaw.split('\n').length} pruned=${ePruned.split('\n').length}`)
      console.log(ePruned)
      const send = et.nodes.find((n) => n.role === 'AXButton' && /Send report/.test(n.title ?? n.description ?? ''))
      check('Electron app started by Wren exposes its page (button found)', !!send, `${et.nodes.length} nodes`)
      if (send) {
        await helper.call('ax_action', { ref: send.ref, action: 'press' })
        check('press a web button by ref', true)
      }
    }
  } catch (e) {
    check('no exception', false, (e as Error).stack ?? String(e))
  } finally {
    helper.stop()
    console.log(failed ? `RESULT FAIL (${failed})` : 'RESULT PASS')
    app.exit(failed ? 1 : 0)
  }
})
