// End-to-end check of context compaction in the real, built app (Linux or Mac), no API key needed.
// A local stand-in for the Anthropic API answers with long scripted replies (and summaries when the
// app asks for one) and reports token usage the way the real API does. The UI is driven over the
// Chrome DevTools Protocol: type in the composer, open the folded messages, press 压缩到这里.
//
// The context window is set to 12k tokens in a throwaway profile so a short chat reaches it.
// With COMPACTION_E2E_FULL=1 it keeps the model's real window (200k for Claude) and threshold (80%)
// and sends replies of about 30k tokens instead, so the default settings are what triggers it.
//
// Usage (after `npm run build`):
//   Linux, headless: xvfb-run -a -s "-screen 0 1600x1000x24" node test/smoke/compaction-e2e.mjs [shots dir]
//   Mac:             node test/smoke/compaction-e2e.mjs [shots dir]
// Prints PASS/FAIL lines and exits 1 on any failure. Uses a throwaway profile, never your own.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const shots = resolve(process.argv[2] ?? join(tmpdir(), 'wren-compaction-shots'))
await mkdir(shots, { recursive: true })
let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  cond ? pass++ : fail++
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const FULL = process.env.COMPACTION_E2E_FULL === '1'
const THRESHOLD = FULL ? 80 : 60

// ---- Stand-in for the Anthropic Messages API (streaming). ----
const requests = [] // every request body
const summaries = [] // the summary requests
const mains = [] // the conversation requests
const isSummary = (body) => String(body.system ?? '').startsWith('You write a working summary')
const textOf = (m) => (typeof m.content === 'string' ? m.content : m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'))
const filler = (k) => `第 ${k} 段回答。` + '这是用来把上下文撑大的长回答，内容本身不重要。'.repeat(FULL ? 1400 : 36)

function sse(res, text, inputTokens) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
  ev('message_start', {
    message: {
      id: `msg_${requests.length}`,
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      // Like the real API with caching: most of the prompt is reported as read from the cache.
      usage: { input_tokens: Math.ceil(inputTokens * 0.1), cache_read_input_tokens: Math.floor(inputTokens * 0.9), cache_creation_input_tokens: 0, output_tokens: 0 }
    }
  })
  ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
  ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
  ev('content_block_stop', { index: 0 })
  ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: Math.ceil(text.length) } })
  ev('message_stop', {})
  res.end()
}
// Rough token count of a request, the same way for every request (CJK ≈ 1 token per character).
const tokensOf = (body) => {
  const s = JSON.stringify({ system: body.system, messages: body.messages, tools: body.tools })
  const cjk = s.match(/[\u2E80-\u9FFF\uFF00-\uFFEF]/g)?.length ?? 0
  return Math.ceil(cjk + (s.length - cjk) / 4)
}
let overflowSent = false
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw || '{}')
  requests.push(body)
  const tokens = tokensOf(body)
  if (isSummary(body)) {
    summaries.push(body)
    const prompt = textOf(body.messages[0])
    const n = summaries.length
    const sawMark = prompt.includes('MARK-早期')
    return sse(res, `## 目标\nRex 在测试长对话（摘要第 ${n} 次）。\n\n## 关键事实\n- 暗号：${sawMark || prompt.includes('暗号 MARK') ? 'MARK-早期' : '（未见）'}\n\n## 下一步\n继续回答 Rex 的问题。`, tokens)
  }
  mains.push(body)
  const last = textOf([...body.messages].reverse().find((m) => m.role === 'user'))
  // One request is "too long" the first time, like the real API's 400.
  if (last.includes('OVERFLOW-TEST') && !overflowSent) {
    overflowSent = true
    res.writeHead(400, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `prompt is too long: ${tokens + 200000} tokens > 200000 maximum` } }))
  }
  const first = textOf(body.messages[0])
  if (/暗号是什么/.test(last)) return sse(res, first.includes('MARK-早期') ? '暗号是 MARK-早期（我从摘要里知道的）。' : '我不知道暗号。', tokens)
  return sse(res, filler(mains.length), tokens)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const apiURL = `http://127.0.0.1:${server.address().port}`

// ---- Throwaway profile: small window, a memory rule. ----
const config = await mkdtemp(join(tmpdir(), 'wren-e2e-'))
const userData = join(config, 'Wren')
await mkdir(join(userData, 'memory'), { recursive: true })
await writeFile(
  join(userData, 'settings.json'),
  JSON.stringify({
    provider: 'anthropic',
    anthropic: { model: 'claude-opus-5-5', baseURL: apiURL, effort: 'low' },
    ...(FULL ? {} : { compaction: { auto: true, threshold: 60, contextWindow: 12000 } })
  })
)
await writeFile(join(userData, 'memory', 'rules.md'), '- 叫我 Rex（RULE-记忆规则）\n')

// ---- Launch the built app with a DevTools port. ----
const electron = join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'electron.cmd' : 'electron')
const port = 9300 + Math.floor(Math.random() * 500)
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
  const idle = () => wait(`!document.querySelector('.activity') && document.querySelector('.composer textarea') && !document.querySelector('.composer .stop, .composer [aria-label="停止"]')`, 60000)
  const say = async (text, expectReply = true) => {
    const before = mains.length
    await setValue('.composer textarea', text)
    await js(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`)
    if (expectReply) {
      const end = Date.now() + 60000
      while (mains.length === before && Date.now() < end) await sleep(100)
      await sleep(600)
      await idle()
    }
  }
  const markers = () => js(`[...document.querySelectorAll('.compaction-label')].map((e) => e.textContent)`)

  await cdp('Page.enable')
  ok('composer is ready', await wait(`document.querySelector('.composer textarea')`, 15000))
  await sleep(1500)
  await click('.side-item', '新对话')
  await sleep(500)

  // 1. A long chat: the context grows until Wren compacts on its own.
  await say('先记个暗号 MARK-早期，后面会问你。' + '这是第一条比较长的消息。'.repeat(20))
  ok('the context pill shows how full the context is', await wait(`/上下文 \\d+%/.test(document.querySelector('.ctx-pill')?.textContent ?? '')`))
  const pct1 = Number((await js(`document.querySelector('.ctx-pill').textContent`)).match(/(\d+)%/)[1])
  let k = 2
  while (summaries.length === 0 && k < 14) {
    await say(`第 ${k} 个问题，请展开讲讲。` + '补充一些背景。'.repeat(20))
    k++
  }
  ok(`auto compaction runs once the context passes ${THRESHOLD}% of the window`, summaries.length >= 1, `after ${k - 1} messages`)
  const s1 = summaries[0]
  ok('the summary request sends no tools and only the transcript', s1 && !s1.tools && s1.messages.length === 1 && textOf(s1.messages[0]).includes('<transcript>'))
  ok('the transcript holds the early message', s1 && textOf(s1.messages[0]).includes('MARK-早期'))
  ok('the summary request does not carry the memory rule', s1 && !JSON.stringify(s1).includes('RULE-记忆规则'))
  const afterAuto = mains.at(-1)
  ok(
    'the next request starts with the summary, not the old messages',
    textOf(afterAuto.messages[0]).includes('<conversation_summary>') && !JSON.stringify(afterAuto.messages).includes('这是第一条比较长的消息')
  )
  ok('the system prompt still carries the memory rule whole', JSON.stringify(afterAuto.system).includes('RULE-记忆规则'))
  const prev = mains.at(-2)
  ok('the request got smaller', tokensOf(afterAuto) < tokensOf(prev), `${tokensOf(prev)} → ${tokensOf(afterAuto)} tokens`)
  ok('a divider shows where it was compacted', (await markers()).some((t) => t.includes('接近上限，自动压缩')), (await markers()).join(' | '))
  const pct2 = Number((await js(`document.querySelector('.ctx-pill').textContent`)).match(/(\d+)%/)[1])
  ok('the pill drops after compaction', pct2 < THRESHOLD, `${pct1}% at start, ${pct2}% now`)
  await js(`document.querySelector('.compaction').scrollIntoView({ block: 'center' })`)
  await shot('compaction-1-auto.png')

  // 2. The originals are still there, folded.
  ok('earlier messages fold into a group', await js(`document.querySelector('.compacted > summary')?.textContent.includes('已压缩')`))
  await js(`document.querySelector('.compacted > summary').click()`)
  ok('opening the group shows the original first message', await wait(`document.querySelector('.compacted[open]')?.textContent.includes('MARK-早期')`))
  await js(`document.querySelector('.compaction-summary > summary').click()`)
  ok('the summary can be read', await wait(`document.querySelector('.compaction-summary[open] .md')?.textContent.includes('摘要第 1 次')`))
  await js(`document.querySelector('.compaction-summary').scrollIntoView({ block: 'center' })`)
  await shot('compaction-2-summary.png')
  await js(`document.querySelector('.compacted > summary').click(); document.querySelector('.compaction-summary > summary').click()`)

  // 3. Wren still knows what was in the compacted part (from the summary).
  await say('之前说的暗号是什么？')
  ok('an answer that needs the early message still works', await wait(`document.body.textContent.includes('暗号是 MARK-早期')`, 10000))

  // 4. 压缩到这里 on a later message.
  const nSum = summaries.length
  const ids = await js(`[...document.querySelectorAll('.messages > .msg')].length`)
  const hovered = await js(`(() => { const items = [...document.querySelectorAll('.messages > .msg')]; const m = items[items.length - 3]; const b = m?.querySelector('.msg-compact'); if (b) b.click(); return !!b })()`)
  ok('each message after the divider offers 压缩到这里', hovered, `${ids} messages visible`)
  ok('压缩到这里 adds a manual divider', await wait(`[...document.querySelectorAll('.compaction-label')].some((e) => e.textContent.includes('手动压缩'))`, 15000))
  const s2 = summaries[nSum]
  ok('a second compaction folds in the previous summary', s2 && textOf(s2.messages[0]).includes('<previous_summary>') && textOf(s2.messages[0]).includes('摘要第 1 次'))
  ok('the messages after the chosen one stay as they are', await js(`(() => { const items = [...document.querySelectorAll('.messages > .msg')]; return items.length >= 2 })()`))
  await js(`[...document.querySelectorAll('.compaction')].at(-1).scrollIntoView({ block: 'center' })`)
  await shot('compaction-3-manual.png')

  // 5. The model says the prompt is too long: Wren compacts and retries without the user doing anything.
  await js(`window.wren.settings.update({ compaction: { auto: false } })`)
  const nMain = mains.length
  await say('OVERFLOW-TEST 再回答一次。')
  await wait(`[...document.querySelectorAll('.compaction-label')].some((e) => e.textContent.includes('超出上限后压缩'))`, 15000)
  ok('a "prompt is too long" error leads to a compaction', (await markers()).some((t) => t.includes('超出上限后压缩')))
  ok('and the same message is answered on the retry', mains.length >= nMain + 2 && (await js(`!document.querySelector('.notice-error')`)))
  await js(`window.wren.settings.update({ compaction: { auto: true } })`)
  await shot('compaction-4-overflow.png')

  // 6. Everything is saved: originals and markers.
  const convId = await js(`(async () => (await window.wren.conversations.list())[0].id)()`)
  const saved = JSON.parse(await readFile(join(userData, 'conversations', `${convId}.json`), 'utf8'))
  const savedMarkers = saved.messages.filter((m) => m.parts.some((p) => p.type === 'compaction'))
  ok('the saved conversation keeps every original message', JSON.stringify(saved.messages).includes('这是第一条比较长的消息'))
  ok('and the three markers', savedMarkers.length === 3, savedMarkers.map((m) => m.parts[0].trigger).join(','))

  // 7. Settings.
  await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true, ctrlKey: true, bubbles: true }))`)
  ok('settings show the compaction section', await wait(`document.body.textContent.includes('上下文压缩') && document.body.textContent.includes('到多少时压缩')`))
  await js(`[...document.querySelectorAll('h4')].find((h) => h.textContent.includes('上下文压缩'))?.scrollIntoView({ block: 'center' })`)
  await shot('compaction-5-settings.png')
} catch (e) {
  fail++
  console.log('FAIL crashed —', e?.stack ?? e)
  console.log(log.slice(-3000))
} finally {
  child.kill()
  server.close()
}
console.log(`\n${pass} passed, ${fail} failed. ${requests.length} API requests (${summaries.length} summaries). Screenshots in ${shots}`)
process.exit(fail ? 1 : 0)
