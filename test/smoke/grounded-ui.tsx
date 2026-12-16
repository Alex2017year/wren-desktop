// Visual check of the 有据回复 panel with a scripted backend: bundle, open in Electron, screenshot.
import { createRoot } from 'react-dom/client'
import type { GroundedDraft, TargetCheck } from '../../src/shared/types'
import { GroundedPanel } from '../../src/renderer/src/components/GroundedPanel'

const draft: GroundedDraft = {
  id: 'd1',
  target: { tabId: 't', app: 'Slack', chatTitle: '#support', lastKeys: [] },
  draft: '你好 Maya，按 12 月起的新规，签收后 15 天内都可以无理由退款。你签收 10 天，还在期限内。方便发一下订单号吗？我这边帮你提交。',
  claims: [
    { text: '签收后 15 天内都可以无理由退款', sources: ['S2'], status: 'blocked', issues: ['S2、S1 对这件事说法不一样'] },
    { text: '你签收 10 天，还在期限内', sources: ['C2', 'S2'], status: 'ok', issues: [] }
  ],
  missing: [{ what: '订单号', ask: '方便发一下订单号吗？' }],
  conflicts: [{ topic: '退款期限', sources: ['S1', 'S2'], note: '旧政策 7 天，新版 15 天' }],
  sources: [
    { id: 'C1', kind: 'chat', label: 'Maya · 09:12', excerpt: '你好，我想问下售后', direction: 'in' },
    { id: 'C2', kind: 'chat', label: 'Maya · 09:13', excerpt: '我上周买的耳机，签收 10 天了，还能退款吗？', direction: 'in' },
    { id: 'S1', kind: 'file', label: '退款政策.md › 退款政策', excerpt: '签收后 7 天内可以无理由退款，运费由买家承担。', relPath: '退款政策.md', folderName: '客服资料', lineStart: 3, lineEnd: 3 },
    { id: 'S2', kind: 'file', label: '2026新版.docx › 退款期限调整', excerpt: '自 12 月起，签收后 15 天内可以无理由退款。', relPath: '2026新版.docx', folderName: '客服资料', lineStart: 3, lineEnd: 3 }
  ],
  folders: ['客服资料'],
  gate: {
    ok: false,
    issues: [
      { rule: 'conflict', level: 'block', text: '第 1 句：S2 和 S1 数字不一样，先确认或摘除一个来源', claim: 0 },
      { rule: 'missing', level: 'warn', text: '缺 1 项信息，草稿应该先问清楚' }
    ]
  },
  createdAt: Date.now(),
  ms: 4200,
  removedSources: [],
  followUpOnly: false
}
if (new URLSearchParams(location.search).get('ok')) {
  draft.gate = { ok: true, issues: [] }
  draft.claims[0] = { ...draft.claims[0], status: 'ok', issues: [] }
  draft.conflicts = []
}
const check: TargetCheck = { status: 'taken-over', chatTitle: '#support', newMessages: [], inputText: '我先看看', text: '输入框里有你自己打的字。要替换、接在后面，还是先不插入？' }
;(window as unknown as { wren: unknown }).wren = {
  grounded: {
    generate: async () => draft,
    cancel: async () => {},
    recheck: async () => draft.gate,
    check: async () => check,
    insert: async () => ({ ok: false, check }),
    metrics: async () => ({ drafts: 12, inserted: 9, medianMsToSendable: 5600, compared: 8, factEdits: 1, avgEditRatio: 0.12 }),
    openSource: async () => true
  }
}
document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') ?? 'light'
createRoot(document.getElementById('root')!).render(
  <div className="assist tall" style={{ maxHeight: 'none', width: 420 }}>
    <GroundedPanel tabId="t" chatTitle="#support" hasMessages />
  </div>
)
