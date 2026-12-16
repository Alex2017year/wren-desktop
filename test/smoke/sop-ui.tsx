// Click-through check of the 总结成 SOP panel and the composer's "按 SOP 做" hint, backed by the
// real SopService, SopLibrary and WorkLog (the model is a stand-in that returns fixed JSON).
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import type { Attachment, Conversation, DeckAnalysis, SopDraftEdit } from '../../src/shared/types'
import { WorkLog, deckSnapshot, type WorkEvent } from '../../src/main/sop/worklog'
import { SopLibrary } from '../../src/main/sop/library'
import { SopService } from '../../src/main/sop/service'
import { SopPanel } from '../../src/renderer/src/components/SopPanel'
import { Composer } from '../../src/renderer/src/components/Composer'

const q = new URLSearchParams(location.search)
const dir = q.get('dir')!
const T0 = Date.parse('2026-12-16T10:00:00+08:00')
const conv: Conversation = {
  id: 'c1',
  title: '更新周报变现效率页',
  createdAt: T0,
  updatedAt: T0,
  computerUse: false,
  messages: [
    { id: 'm1', role: 'user', createdAt: T0, parts: [{ type: 'text', text: '帮我更新周报的变现效率页，数据在后台' }] },
    { id: 'm2', role: 'assistant', createdAt: T0 + 1000, parts: [{ type: 'tool_call', id: 't1', name: 'browser_navigate', input: { url: 'https://example.com/report' } }] },
    { id: 'm3', role: 'user', createdAt: T0 + 2000, parts: [{ type: 'tool_result', toolCallId: 't1', name: 'browser_navigate', content: [{ type: 'text', text: '页面标题：周报后台' }] }] },
    { id: 'm4', role: 'assistant', createdAt: T0 + 3000, parts: [{ type: 'text', text: '已经打开周报后台，导出了上周 7 天的数据。' }] }
  ]
}
const deck = {
  id: 'd1',
  pptx: '/x/weekly.pptx',
  pptxName: 'weekly.pptx',
  slides: [],
  slideIndex: 3,
  slideTitle: '2. 变现效率',
  data: [{ path: '/x/d.csv', name: 'daily_metrics.csv', rows: 30, columns: ['Date', 'Total_Revenue', 'IAP_Revenue'], dateColumn: 'Date', from: null, to: null, daily: true, removed: false }],
  period: { from: '2023-01-24', to: '2023-01-30', prevFrom: '2023-01-17', prevTo: '2023-01-23' },
  slots: [
    { id: 'a', kind: 'number', label: '周总收入', context: '', oldText: '$32,118', formula: 'sum(Total_Revenue)', formulaFrom: 'auto', why: '', newText: '$43,179', newValue: null, oldValue: null, sources: [], status: 'changed', issues: [], kept: false },
    { id: 'b', kind: 'number', label: '内购收入', context: '', oldText: '$21,005', formula: 'sum(IAP_Revenue)', formulaFrom: 'user', why: '', newText: '$29,840', newValue: null, oldValue: null, sources: [], status: 'changed', issues: [], kept: false }
  ],
  issues: [],
  ok: true,
  changed: 2,
  usedModel: false,
  ms: 1
} as DeckAnalysis
const reply = JSON.stringify({
  title: '周报变现效率页更新',
  goal: '每周用后台数据更新变现效率页',
  triggers: ['更新周报', '变现效率页'],
  inputs: [{ text: '后台导出的 7 天数据', refs: ['R3'] }],
  steps: [
    { text: '打开周报后台导出数据', refs: ['R2'] },
    { text: '内购收入用 sum(IAP_Revenue)', refs: ['R6'] }
  ],
  checks: [{ text: '收入要核对 30 天', refs: ['R5'] }],
  pitfalls: [{ text: '不要改原文件', refs: ['R42'] }]
})
const store: { d?: Record<string, WorkEvent[]> } = {}
const log = new WorkLog({ read: async () => store.d, write: async (d) => void (store.d = d) })
log.record('c1', { kind: 'deck', key: 'd1', at: T0 + 4000, deck: deckSnapshot(deck) })
const lib = new SopLibrary(() => dir)
const sop = new SopService({
  provider: () => ({ id: 'fake', runTurn: async () => ({ parts: [{ type: 'text', text: reply }], stopReason: 'end_turn' }) }) as never,
  worklog: log,
  library: lib,
  conversations: { get: async (id) => (id === 'c1' ? conv : undefined), list: async () => [] }
})
const used: string[] = []
const info = async () => ({ dir, entries: await lib.list(), inKnowledge: false })
;(window as unknown as Record<string, unknown>).sopUsed = used
;(window as unknown as Record<string, unknown>).wren = {
  sop: {
    summarize: (id: string, hint?: string) => sop.summarize(id, hint),
    cancel: async () => {},
    recheck: (id: string, e: SopDraftEdit) => sop.recheck(id, e),
    save: (id: string, e: SopDraftEdit, r?: string) => sop.save(id, e, r),
    library: () => (lib.invalidate(), info()),
    read: async (id: string) => (await lib.read(id))?.text ?? null,
    remove: async (id: string) => (await lib.remove(id), info()),
    match: (t: string) => lib.match(t),
    open: async () => true,
    pickDir: info,
    addToKnowledge: info
  }
}

function Page(): React.JSX.Element {
  const [att, setAtt] = useState<Attachment[]>([])
  return (
    <div style={{ display: 'flex', flexDirection: 'column', width: 560 }}>
      <div style={{ height: 1100, display: 'flex', flexDirection: 'column' }}>
        <SopPanel conv={{ id: 'c1', title: conv.title }} request={0} onUse={(e, t) => used.push(`${e.title}|${t.length}`)} />
      </div>
      <div id="composer" style={{ padding: 12 }}>
        <Composer
          running={false}
          attachments={att}
          setAttachments={setAtt}
          computerUse={false}
          onToggleComputerUse={() => {}}
          settings={null}
          onSaveSettings={async () => {}}
          plugins={[]}
          disabledPlugins={[]}
          onTogglePlugin={() => {}}
          onManagePlugins={() => {}}
          imChat={null}
          imContext={false}
          onToggleImContext={() => {}}
          placeholder="问点什么"
          onSend={() => {}}
          onStop={() => {}}
          onUseSop={(e, t) => setAtt((xs) => [...xs, { kind: 'file', id: `sop-${e.id}`, label: `SOP：${e.title}`, name: e.name, mediaType: 'text/markdown', size: t.length, text: t }])}
        />
      </div>
    </div>
  )
}
document.documentElement.dataset.theme = 'light'
createRoot(document.getElementById('root')!).render(<Page />)
