// End-to-end check of 定时任务 (scheduled tasks) in the real, built app, no API key needed.
// A local stand-in for the Anthropic API answers with scripted turns; the UI is driven over the
// Chrome DevTools Protocol. Covers: making a task on the page, running it, a timed run while the
// window is closed (hidden), the notification and its click, the tray menu, a task made from a
// conversation (with its approval dialog), one Wren per profile, quitting from the tray, and a
// missed run caught up on the next start.
//
// Usage (after `npm run build`):
//   Linux, headless, with the fake desktop shell (notifications + tray over D-Bus):
//     NOTIFYD=/path/to/notifyd.mjs dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1000x24" node test/smoke/scheduler-e2e.mjs [shots dir]
//   Mac: node test/smoke/scheduler-e2e.mjs [shots dir]   (real notifications; tray and click checks are skipped)
// Prints PASS/FAIL lines and exits 1 on any failure. Uses a throwaway profile, never your own.
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { appendFile, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const shots = resolve(process.argv[2] ?? join(tmpdir(), 'wren-scheduler-shots'))
await mkdir(shots, { recursive: true })
let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  cond ? pass++ : fail++
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (f, ms = 10000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await f()) return true
    await sleep(150)
  }
  return false
}

// ---- Stand-in for the Anthropic Messages API (streaming). ----
const requests = []
function sse(res, blocks, stop) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  ev('message_start', {
    message: { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } }
  })
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      ev('content_block_start', { index, content_block: { type: 'text', text: '' } })
      ev('content_block_delta', { index, delta: { type: 'text_delta', text: b.text } })
    } else {
      ev('content_block_start', { index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } })
      ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } })
    }
    ev('content_block_stop', { index })
  })
  ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } })
  ev('message_stop', {})
  res.end()
}
const userTexts = (body) =>
  body.messages
    .filter((m) => m.role === 'user')
    .flatMap((m) => (typeof m.content === 'string' ? [m.content] : m.content.filter((b) => b.type === 'text').map((b) => b.text)))
    .join('\n')
const lastResults = (body) => {
  const m = body.messages.at(-1)
  return typeof m.content === 'string' ? [] : m.content.filter((b) => b.type === 'tool_result')
}
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw || '{}')
  requests.push(body)
  const text = userTexts(body)
  const results = lastResults(body)
  if (/发邮件/.test(text)) {
    if (!results.length) return sse(res, [{ type: 'tool_use', id: `toolu_${requests.length}`, name: 'memory_write', input: { action: 'add', text: '周五发周报', kind: 'other' } }], 'tool_use')
    return sse(res, [{ type: 'text', text: '邮件草稿写好了，记下这条要你同意。' }], 'end_turn')
  }
  if (/提醒我看日报/.test(text)) {
    if (!results.length)
      return sse(res, [{ type: 'tool_use', id: `toolu_${requests.length}`, name: 'schedule_task', input: { action: 'create', name: '看日报', prompt: '提醒我看日报', daily_time: '09:00', days: [1, 2, 3, 4, 5] } }], 'tool_use')
    return sse(res, [{ type: 'text', text: results[0].is_error ? '没建成。' : '建好了：工作日 09:00 提醒你。' }], 'end_turn')
  }
  if (/早报/.test(text)) return sse(res, [{ type: 'text', text: '今天 3 条：AI 芯片、稳定币、支付合规。' }], 'end_turn')
  return sse(res, [{ type: 'text', text: '好的。' }], 'end_turn')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const apiURL = `http://127.0.0.1:${server.address().port}`

// ---- Throwaway profile. Memory asks before saving, so an unattended run meets an approval. ----
const config = await mkdtemp(join(tmpdir(), 'wren-sched-e2e-'))
const userData = join(config, 'Wren')
await mkdir(userData, { recursive: true })
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({ provider: 'anthropic', anthropic: { model: 'claude-opus-5-5', baseURL: apiURL, effort: 'low' }, memory: { enabled: true, autoSave: false } })
)
const notifyLog = join(config, 'notify.log')
const schedFile = join(userData, 'scheduler.json')
const notes = async () => (existsSync(notifyLog) ? (await readFile(notifyLog, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])

// ---- Optional fake desktop shell (Linux): notifications and the tray over D-Bus. ----
let shell = null
const shellLog = join(config, 'shell.log')
const shellCtrl = join(config, 'shell.ctrl')
const shellEvents = async () => (existsSync(shellLog) ? (await readFile(shellLog, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const shellCmd = (c) => appendFile(shellCtrl, c + '\n')
if (process.env.NOTIFYD) {
  shell = spawn(process.execPath, [process.env.NOTIFYD], { env: { ...process.env, LOG: shellLog, CTRL: shellCtrl }, stdio: 'inherit' })
  await until(async () => (await shellEvents()).some((e) => e.kind === 'ready'), 5000)
}

// ---- Launch the built app with a DevTools port. ----
const electron = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'electron.cmd' : 'electron')
const env = { ...process.env, XDG_CONFIG_HOME: config, HOME: process.platform === 'darwin' ? process.env.HOME : config, ANTHROPIC_API_KEY: 'test-key', WREN_NOTIFY_LOG: notifyLog }
let child = null
let log = ''
let port = 0
function launch() {
  port = 9300 + Math.floor(Math.random() * 500)
  const args = [root, `--remote-debugging-port=${port}`]
  if (process.platform === 'linux') args.push('--no-sandbox', '--password-store=basic')
  const c = spawn(electron, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  c.stdout.on('data', (d) => (log += d))
  c.stderr.on('data', (d) => (log += d))
  c.exited = new Promise((r) => c.on('exit', r))
  return c
}

let ws = null
let cdp = null
async function connect() {
  let page = null
  for (let i = 0; i < 100 && !page; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      page = list.find((t) => t.type === 'page' && /renderer\/index\.html$/.test(t.url.replace(/\?.*$/, '')))
    } catch {}
    if (!page) await sleep(200)
  }
  if (!page) throw new Error('main window did not appear\n' + log.slice(-2000))
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
  let seq = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
  cdp = (method, params = {}) =>
    new Promise((r) => {
      const id = ++seq
      pending.set(id, r)
      ws.send(JSON.stringify({ id, method, params }))
    })
}
const js = async (expr) => {
  const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'evaluate failed')
  return r.result?.result?.value
}
const wait = async (cond, ms = 8000) => until(() => js(`!!(${cond})`).catch(() => false), ms)
const shot = async (name) => {
  const r = await cdp('Page.captureScreenshot', { format: 'png' })
  if (r.result?.data) await writeFile(join(shots, name), Buffer.from(r.result.data, 'base64'))
}
const click = (selector, label) =>
  js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)}) && !x.disabled); if (b) b.click(); return !!b })()`)
const setValue = (selector, value) =>
  js(`(() => { const t = document.querySelector(${JSON.stringify(selector)}); if (!t) return false; const proto = t.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : t.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(t, ${JSON.stringify(value)}); t.dispatchEvent(new Event(t.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return true })()`)
const say = async (text) => {
  await setValue('.composer textarea', text)
  await js(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
}
const visible = () => js(`document.visibilityState === 'visible'`).catch(() => false)
const sched = async () => JSON.parse(await readFile(schedFile, 'utf8'))
const hasX = (() => {
  try {
    execFileSync('xdotool', ['version'], { stdio: 'ignore' })
    return process.platform === 'linux'
  } catch {
    return false
  }
})()

try {
  child = launch()
  await connect()
  await cdp('Page.enable')
  ok('app window opens with 定时任务 in the sidebar', await wait(`[...document.querySelectorAll('.side-item')].some((b) => b.textContent.includes('定时任务'))`, 15000))
  await sleep(1500)

  // 1. Make a task on the page.
  await click('.side-item', '定时任务')
  ok('the page opens on the new-task form when there are none', await wait(`document.querySelector('.scheduler-page .task-form')`))
  await setValue('.task-form input[maxlength="80"]', '每日早报')
  await setValue('.task-form textarea', '早报：看看今天和 AI、支付有关的新闻，挑 3 条。')
  await click('.task-form .chip', '一')
  await click('.task-form .chip', '三')
  await click('.task-form .chip', '五')
  await setValue('.task-form .sched-time', '08:30')
  ok('the form says the schedule in words', await wait(`document.querySelector('.sched-preview')?.textContent === '每周一、三、五 08:30'`))
  await shot('sched-1-form.png')
  await click('.task-form button', '创建')
  ok('the new task shows with its schedule and next run', await wait(`document.querySelector('.task-detail h2')?.textContent === '每日早报' && document.querySelector('.task-facts').textContent.includes('每周一、三、五 08:30') && document.querySelector('.task-facts').textContent.includes('下一次')`))
  const s1 = await sched()
  ok('it is saved to scheduler.json', s1.tasks.length === 1 && s1.tasks[0].schedule.days?.join() === '1,3,5' && s1.tasks[0].nextRunAt > Date.now())

  // 2. Run it now.
  const before = requests.length
  await click('.task-detail button', '立即运行')
  ok('立即运行 finishes and lists the run with Wren\'s answer', await wait(`document.querySelector('.task-detail .run-row.ok .run-summary')?.textContent.includes('今天 3 条')`, 15000))
  const req = requests[before]
  ok('the run tells the model it is a scheduled run with nobody there', JSON.stringify(req?.messages ?? '').includes('定时任务「每日早报」· 你在定时任务页点了“立即运行”'))
  ok('a scheduled run is not offered computer use', !req?.tools?.some((t) => t.type?.startsWith('computer') || t.name === 'computer'))
  ok('a notification is sent for the run', await until(async () => (await notes()).some((n) => n.title === 'Wren · 每日早报' && n.body.includes('今天 3 条'))))
  if (shell) ok('…and reaches the desktop notification service', await until(async () => (await shellEvents()).some((e) => e.kind === 'notify' && e.summary === 'Wren · 每日早报')))
  ok('the run is still scheduled as before', (await sched()).tasks[0].nextRunAt === s1.tasks[0].nextRunAt)
  await shot('sched-2-ran.png')

  // 3. Pause and resume.
  await js(`document.querySelector('.task-detail .switch input').click()`)
  ok('switching it off clears the next run', await until(async () => (await sched()).tasks[0].nextRunAt === null && (await sched()).tasks[0].enabled === false))
  await js(`document.querySelector('.task-detail .switch input').click()`)
  ok('switching it on schedules it again', await until(async () => (await sched()).tasks[0].nextRunAt > Date.now()))

  // 4. A one-off due in a few seconds, with the window closed. It meets an approval: declined.
  const due = Date.now() + 6000
  await js(`window.wren.scheduler.create({ name: '发周报', prompt: '发邮件前先把“周五发周报”记下来', schedule: { kind: 'once', at: ${due} } })`)
  await js(`document.querySelector('.scheduler-page .page-close').click()`)
  await js(`window.close()`)
  ok('closing the window hides it; Wren keeps running', await until(async () => !(await visible()), 5000) && child.exitCode === null)
  ok('the timed run happens with the window closed', await until(async () => (await sched()).runs.some((r) => r.taskName === '发周报' && r.status === 'ok'), 20000))
  const weekly = (await sched()).runs.find((r) => r.taskName === '发周报')
  ok('no dialog blocked it: the approval was declined and named in the result', weekly?.summary?.includes('已跳过：Wren 想记下这条'), weekly?.summary)
  const mem = join(userData, 'memory', 'memories.md')
  ok('the declined step did not happen', !existsSync(mem) || !(await readFile(mem, 'utf8')).includes('周五发周报'))
  ok('the one-off is switched off after it ran', (await sched()).tasks.find((t) => t.name === '发周报')?.enabled === false)
  ok('its notification is sent', await until(async () => (await notes()).some((n) => n.title === 'Wren · 发周报')))

  if (shell) {
    const n = (await shellEvents()).filter((e) => e.kind === 'notify' && e.summary === 'Wren · 发周报').at(-1)
    ok('the desktop shows that notification with a click action', !!n && n.actions.includes('default'), JSON.stringify(n?.actions))
    // 5. Click it: the window comes back on that run's conversation.
    await shellCmd(`click ${n?.id}`)
    ok('clicking the notification brings the window back', await until(visible, 8000))
    ok('…on the run\'s conversation', await wait(`document.querySelector('.chat-title')?.textContent.startsWith('⏰ 发周报') && document.body.textContent.includes('邮件草稿写好了')`))
    await shot('sched-3-from-notification.png')

    // 6. Tray menu.
    ok('a tray icon is registered', await until(async () => (await shellEvents()).some((e) => e.kind === 'tray'), 5000))
    await shellCmd('menu')
    await until(async () => (await shellEvents()).some((e) => e.kind === 'menu'), 5000)
    const menu = (await shellEvents()).filter((e) => e.kind === 'menu').at(-1)?.items?.map((i) => i.label.replace(/_/g, '')) ?? []
    ok('the tray menu has open, the next task and quit', menu.includes('打开 Wren') && menu.includes('退出 Wren') && menu.some((l) => l.startsWith('每日早报 · ')), menu.join(' | '))
    await js(`window.close()`)
    await until(async () => !(await visible()), 5000)
    await shellCmd('menuclick 打开 Wren')
    ok('"打开 Wren" in the tray brings the hidden window back', await until(visible, 8000))
  }

  // 7. One Wren per profile: opening it again shows the running one.
  await js(`window.close()`)
  await until(async () => !(await visible()), 5000)
  const second = launch()
  const code = await Promise.race([second.exited, sleep(15000).then(() => 'timeout')])
  ok('a second launch exits right away', code !== 'timeout', String(code))
  ok('…and brings the running window back', await until(visible, 8000))

  // 8. A task made from a conversation asks first (native dialog: Enter = 允许).
  if (hasX) {
    await click('.side-item', '新对话')
    await sleep(400)
    await say('工作日早上 9 点提醒我看日报')
    await sleep(2500)
    execFileSync('xdotool', ['key', 'Return'])
    ok('Wren asked, and after 允许 the task exists', await until(async () => (await sched()).tasks.some((t) => t.name === '看日报' && t.source === 'model'), 10000))
    ok('…and says so in the chat', await wait(`document.body.textContent.includes('建好了：工作日 09:00')`, 10000))
    await shot('sched-4-from-chat.png')
  }

  await click('.side-item', '定时任务')
  await wait(`document.querySelector('.scheduler-page')`)
  await click('.scheduler-page .page-item', '运行记录')
  ok('运行记录 lists the runs', await wait(`document.querySelectorAll('.scheduler-page .run-row').length >= 2`))
  await shot('sched-5-runs.png')

  // 9. Quit (from the tray where there is one), then start again after a missed time: it catches up once.
  if (shell) await shellCmd('menuclick 退出 Wren')
  else child.kill()
  const quit = await Promise.race([child.exited, sleep(10000).then(() => 'timeout')])
  ok('退出 Wren quits for real', quit !== 'timeout')
  const data = await sched()
  const daily = data.tasks.find((t) => t.name === '每日早报')
  daily.nextRunAt = Date.now() - 2 * 3600_000
  await writeFile(schedFile, JSON.stringify(data))
  const notesBefore = (await notes()).length
  child = launch()
  await connect()
  ok('on the next start the missed run is caught up, marked late', await until(async () => (await sched()).runs.some((r) => r.taskName === '每日早报' && r.late && r.status === 'ok'), 20000))
  ok('its notification says it ran late', await until(async () => (await notes()).slice(notesBefore).some((n) => n.title === 'Wren · 每日早报' && n.body.startsWith('（补跑）'))))
  ok('and the next run is in the future again', (await sched()).tasks.find((t) => t.name === '每日早报').nextRunAt > Date.now())
} catch (e) {
  fail++
  console.log('FAIL crashed —', e?.stack ?? e)
  console.log(log.slice(-3000))
} finally {
  child?.kill()
  shell?.kill()
  server.close()
}
console.log(`\n${pass} passed, ${fail} failed. Screenshots in ${shots}`)
process.exit(fail ? 1 : 0)
