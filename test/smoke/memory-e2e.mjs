// End-to-end check of long-term memory in the real, built app (Linux or Mac), no API key needed.
// A local stand-in for the Anthropic API answers with scripted turns; the real app talks to it over
// HTTP with the real SDK, real tools and the real system prompt. The UI is driven over the Chrome
// DevTools Protocol, the way a person would: type in the composer, press Enter, open 记忆, edit.
//
// Usage (after `npm run build`):
//   Linux, headless: xvfb-run -a -s "-screen 0 1600x1000x24" node test/smoke/memory-e2e.mjs [shots dir]
//   Mac:             node test/smoke/memory-e2e.mjs [shots dir]
// Prints PASS/FAIL lines and exits 1 on any failure. Uses a throwaway profile, never your own.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const shots = resolve(process.argv[2] ?? join(tmpdir(), 'wren-memory-shots'))
await mkdir(shots, { recursive: true })
let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  cond ? pass++ : fail++
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
const lastUser = (body) => {
  const m = [...body.messages].reverse().find((x) => x.role === 'user')
  const c = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content
  return { text: c.filter((b) => b.type === 'text').map((b) => b.text).join('\n'), results: c.filter((b) => b.type === 'tool_result') }
}
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw || '{}')
  requests.push(body)
  const { text, results } = lastUser(body)
  if (results.length) {
    const err = results.some((r) => r.is_error)
    return sse(res, [{ type: 'text', text: err ? '这个不能记：记忆里不放密钥。' : '记下了，Rex。' }], 'end_turn')
  }
  const remember = /记住(.*)$/.exec(text)
  if (remember) {
    const note = remember[1].replace(/^[：:，,\s]+/, '').trim() || text
    return sse(res, [{ type: 'tool_use', id: `toolu_${requests.length}`, name: 'memory_write', input: { action: 'add', text: note, kind: 'preference' } }], 'tool_use')
  }
  const knows = /叫我 Rex/.test(typeof body.system === 'string' ? body.system : JSON.stringify(body.system))
  return sse(res, [{ type: 'text', text: knows ? '好的 Rex，先说结论：先做长期记忆。' : '你好，请问怎么称呼你？' }], 'end_turn')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const apiURL = `http://127.0.0.1:${server.address().port}`

// ---- Throwaway profile: settings point at the stand-in. ----
const config = await mkdtemp(join(tmpdir(), 'wren-e2e-'))
const userData = join(config, 'Wren')
await mkdir(userData, { recursive: true })
await writeFile(join(userData, 'settings.json'), JSON.stringify({ provider: 'anthropic', anthropic: { model: 'claude-opus-5-5', baseURL: apiURL, effort: 'low' } }))
const memDir = join(userData, 'memory')
const notes = async () => (existsSync(join(memDir, 'memories.md')) ? readFile(join(memDir, 'memories.md'), 'utf8') : '')
const bullets = async () => (await notes()).split('\n').filter((l) => l.startsWith('- '))

// ---- Launch the built app with a DevTools port. ----
const electron = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'electron.cmd' : 'electron')
const port = 9300 + Math.floor(Math.random() * 500)
// Launch the package (not out/main/index.js) so the app is named Wren and uses <config>/Wren.
const args = [root, `--remote-debugging-port=${port}`]
if (process.platform === 'linux') args.push('--no-sandbox', '--password-store=basic')
const child = spawn(electron, args, {
  env: { ...process.env, XDG_CONFIG_HOME: config, HOME: process.platform === 'darwin' ? process.env.HOME : config, ANTHROPIC_API_KEY: 'test-key', ELECTRON_ENABLE_LOGGING: '0' },
  stdio: ['ignore', 'pipe', 'pipe']
})
let log = ''
child.stdout.on('data', (d) => (log += d))
child.stderr.on('data', (d) => (log += d))

async function target() {
  for (let i = 0; i < 100; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
      const page = list.find((t) => t.type === 'page' && /renderer\/index\.html/.test(t.url) && !/#|\?/.test(t.url.replace(/\?.*$/, '')))
      if (page) return page
    } catch {}
    await sleep(200)
  }
  throw new Error('main window did not appear\n' + log.slice(-2000))
}

let cdp
try {
  const page = await target()
  const ws = new WebSocket(page.webSocketDebuggerUrl)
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
  const js = async (expr) => {
    const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'evaluate failed')
    return r.result?.result?.value
  }
  const wait = async (cond, ms = 8000) => {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (await js(`!!(${cond})`).catch(() => false)) return true
      await sleep(100)
    }
    return false
  }
  const shot = async (name) => {
    const r = await cdp('Page.captureScreenshot', { format: 'png' })
    if (r.result?.data) await writeFile(join(shots, name), Buffer.from(r.result.data, 'base64'))
  }
  const click = (selector, label) =>
    js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)}) && !x.disabled); if (b) b.click(); return !!b })()`)
  const setValue = (selector, value) =>
    js(`(() => { const t = document.querySelector(${JSON.stringify(selector)}); if (!t) return false; const proto = t.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(t, ${JSON.stringify(value)}); t.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  const say = async (text) => {
    await setValue('.composer textarea', text)
    await js(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
  }
  const newChat = () => click('.side-item', '新对话')

  await cdp('Page.enable')
  ok('app window opens with 记忆 in the sidebar', await wait(`[...document.querySelectorAll('.side-item')].some((b) => b.textContent.includes('记忆'))`, 15000))
  ok('composer is ready', await wait(`document.querySelector('.composer textarea')`))
  // The app makes its first conversation right after the window loads; start from a fresh one.
  await sleep(1500)
  await newChat()
  await sleep(500)

  // 1. Tell Wren something lasting; it saves a note.
  const before = requests.length
  await say('以后叫我 Rex，回答先给结论。记住：叫我 Rex，回答先给结论')
  ok('model reply after saving shows in the chat', await wait(`document.body.textContent.includes('记下了，Rex。')`, 15000))
  const first = requests[before]
  ok('memory_write is offered to the model', !!first?.tools?.some((t) => t.name === 'memory_write'))
  ok('the first conversation starts with no <memory> block', first && !JSON.stringify(first.system).includes('<memory>'))
  await sleep(300)
  ok('the reply shows once (no late partial after it is saved)', (await js(`[...document.querySelectorAll('.md')].filter((e) => e.textContent.trim() === '记下了，Rex。').length`)) === 1)
  ok('the save shows as a step in the chat', await js(`[...document.querySelectorAll('.tool-label')].some((l) => l.textContent.includes('记忆 · 记下'))`))
  const b1 = await bullets()
  ok('the note is in memories.md', b1.length === 1 && b1[0].includes('叫我 Rex，回答先给结论') && b1[0].includes('src=model'), b1.join(' | '))
  await shot('memory-1-chat-save.png')

  // 2. A new conversation knows it.
  await newChat()
  await wait(`!document.body.textContent.includes('记下了，Rex。')`)
  const before2 = requests.length
  await say('今天先做什么？')
  ok('a new conversation uses what was remembered', await wait(`document.body.textContent.includes('好的 Rex，先说结论')`, 15000))
  const sys2 = JSON.stringify(requests[before2]?.system ?? '')
  ok('its system prompt carries the <memory> block with the note', sys2.includes('<memory>') && /\[m[0-9a-f]{6}\] \(偏好, \d{4}-\d{2}-\d{2}\) 叫我 Rex/.test(sys2))
  await shot('memory-2-new-chat.png')

  // 3. Secrets are refused.
  await newChat()
  await sleep(300)
  await say('记住：我的 GitHub token 是 ghp_abcdefghijklmnopqrstuvwxyz0123456789')
  ok('a secret is refused and the model says so', await wait(`document.body.textContent.includes('这个不能记')`, 15000))
  const refused = requests.at(-1).messages.at(-1).content.find((b) => b.type === 'tool_result')
  ok('the tool result is an error that names the reason', !!refused?.is_error && JSON.stringify(refused.content).includes('access token'))
  ok('nothing new in memories.md', (await bullets()).length === 1)

  // 4. The 记忆 page: see, edit, add, rules.
  await click('.side-item', '记忆')
  ok('记忆 page opens and lists the note', await wait(`document.querySelector('.memory-page .mem-row') && document.querySelector('.memory-page').textContent.includes('叫我 Rex，回答先给结论')`))
  ok('it says which conversation the note came from', await js(`document.querySelector('.mem-row .mem-meta').textContent.includes('Wren 记的') && document.querySelector('.mem-row .mem-meta').textContent.includes('来自哪次对话')`))
  await shot('memory-3-page.png')
  await click('.mem-row button', '改')
  await wait(`document.querySelector('.mem-row.editing textarea')`)
  await setValue('.mem-row.editing textarea', '叫我 Rex，回答先给结论，再给理由')
  await click('.mem-row.editing button', '保存')
  ok('editing a note on the page rewrites the file', await wait(`!document.querySelector('.mem-row.editing')`) && (await notes()).includes('再给理由') && (await notes()).includes('src=user'))
  await setValue('.mem-add input', '写代码默认 Go 后端、React + TypeScript 前端')
  await js(`(() => { const s = document.querySelector('.mem-add select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'profile'); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
  await click('.mem-add button', '添加')
  ok('adding a note on the page works', await wait(`document.querySelectorAll('.mem-row').length === 2`) && (await notes()).includes('kind=profile'))
  await setValue('.mem-add input', '公司邮箱密码：Hunter2!')
  await click('.mem-add button', '添加')
  ok('the page refuses a password too', await wait(`document.querySelector('.memory-page .detail-error')?.textContent.includes('密码')`) && (await bullets()).length === 2)
  await click('.memory-page .page-item', '你的规则')
  await wait(`document.querySelector('.mem-rules-text')`)
  await setValue('.mem-rules-text', '- 发邮件前一定先给我看草稿\n- 讲技术时多用图')
  await click('.mem-rules button', '保存规则')
  ok('rules are saved to rules.md', await wait(`document.body.textContent.includes('已保存')`) && (await readFile(join(memDir, 'rules.md'), 'utf8')).includes('先给我看草稿'))
  await shot('memory-4-rules.png')
  await click('.memory-page .page-item', 'Wren 记下的')
  await wait(`document.querySelectorAll('.mem-row').length === 2`)
  await shot('memory-5-notes.png')

  // 5. Rules and edits reach the next conversation; switching memory off removes it all.
  await js(`document.querySelector('.memory-page .page-close').click()`)
  await newChat()
  await sleep(300)
  const before5 = requests.length
  await say('你好')
  await wait(`document.body.textContent.includes('好的 Rex')`, 15000)
  const sys5 = JSON.stringify(requests[before5]?.system ?? '')
  ok('the next prompt has the rules first, then the edited and added notes', sys5.indexOf('先给我看草稿') > -1 && sys5.indexOf('先给我看草稿') < sys5.indexOf('再给理由') && sys5.includes('React + TypeScript'))

  await click('.side-item', '记忆')
  await wait(`document.querySelector('.memory-page')`)
  await js(`[...document.querySelectorAll('.mem-switches label')].find((l) => l.textContent.includes('启用记忆')).querySelector('input').click()`)
  ok('switching memory off says what it means', await wait(`document.querySelector('.mem-switches').textContent.includes('新对话不带记忆')`))
  await js(`document.querySelector('.memory-page .page-close').click()`)
  await newChat()
  await sleep(300)
  const before6 = requests.length
  await say('你好')
  await wait(`document.body.textContent.includes('请问怎么称呼你')`, 15000)
  const r6 = requests[before6]
  ok('with memory off: no <memory> block and no memory_write tool', r6 && !JSON.stringify(r6.system).includes('<memory>') && !r6.tools?.some((t) => t.name === 'memory_write'))
  const settings = JSON.parse(await readFile(join(userData, 'settings.json'), 'utf8'))
  ok('the switch is saved in settings', settings.memory?.enabled === false)

  // 6. Clear everything from the page; rules stay.
  await click('.side-item', '记忆')
  await wait(`document.querySelector('.memory-page')`)
  await js(`[...document.querySelectorAll('.mem-switches label')].find((l) => l.textContent.includes('启用记忆')).querySelector('input').click()`)
  await js(`window.confirm = () => true`)
  await click('.mem-clear button', '全部清空')
  ok('全部清空 empties memories.md and keeps rules.md', await wait(`document.querySelector('.mem-empty')`) && (await bullets()).length === 0 && (await readFile(join(memDir, 'rules.md'), 'utf8')).includes('草稿'))
  console.log('files:', (await readdir(memDir)).join(', '))
} catch (e) {
  fail++
  console.log('FAIL crashed —', e?.stack ?? e)
  console.log(log.slice(-3000))
} finally {
  child.kill()
  server.close()
}
console.log(`\n${pass} passed, ${fail} failed. Screenshots in ${shots}`)
process.exit(fail ? 1 : 0)
