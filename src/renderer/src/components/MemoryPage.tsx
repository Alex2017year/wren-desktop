import { useEffect, useState } from 'react'
import type { MemoryItem, MemoryKind, MemorySettings, MemoryView } from '@shared/types'
import { IconMemory, IconPlus, IconTrash, IconX } from './icons'

const clean = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export const KINDS: Array<{ kind: MemoryKind; label: string }> = [
  { kind: 'preference', label: '偏好' },
  { kind: 'profile', label: '关于你' },
  { kind: 'project', label: '进行中' },
  { kind: 'other', label: '其他' }
]

function ymd(ms: number): string {
  if (!ms) return ''
  const d = new Date(ms)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

/** The subset of window.wren.memory the page needs; tests pass their own. */
export type MemoryApi = Pick<Window['wren']['memory'], 'get' | 'setRules' | 'add' | 'update' | 'remove' | 'clear' | 'open' | 'onChanged'>

/**
 * 记忆: everything Wren carries from one conversation to the next, in one place.
 * Two parts, like CLAUDE.md + auto memory: rules you write yourself, and notes Wren saved (each one
 * visible, editable and deletable). Two switches: memory on/off, and whether Wren saves without asking.
 */
export function MemoryPage(props: {
  settings: MemorySettings
  onSettings: (s: Partial<MemorySettings>) => Promise<void>
  onClose: () => void
  onOpenConversation?: (id: string) => void
  api?: MemoryApi
}): React.JSX.Element {
  const api = props.api ?? window.wren.memory
  const [view, setView] = useState<MemoryView | null>(null)
  const [tab, setTab] = useState<'notes' | 'rules'>('notes')
  const [err, setErr] = useState('')

  useEffect(() => {
    void api.get().then(setView, (e) => setErr(clean(e)))
    return api.onChanged(setView)
  }, [api])

  const run = async (f: () => Promise<MemoryView | void>): Promise<boolean> => {
    setErr('')
    try {
      const v = await f()
      if (v) setView(v)
      return true
    } catch (e) {
      setErr(clean(e))
      return false
    }
  }

  const items = view?.items ?? []
  return (
    <div className="modal-back" onMouseDown={props.onClose}>
      <div className="page-modal memory-page" onMouseDown={(e) => e.stopPropagation()}>
        <div className="page-side">
          <div className="page-title">
            <IconMemory size={16} /> 记忆
          </div>
          <p className="muted small">Wren 把这里的内容带进每个新对话，所以不用每次重新交代。都存在你电脑上的两个 Markdown 文件里。</p>
          <button className={`page-item ${tab === 'notes' ? 'sel' : ''}`} onClick={() => setTab('notes')}>
            <span className="page-item-name">Wren 记下的</span>
            <span className="muted small">{items.length}</span>
          </button>
          <button className={`page-item ${tab === 'rules' ? 'sel' : ''}`} onClick={() => setTab('rules')}>
            <span className="page-item-name">你的规则</span>
            <span className="muted small">{view?.rules.trim() ? '已写' : '空'}</span>
          </button>
          <div className="mem-switches">
            <label className="switch">
              <input type="checkbox" checked={props.settings.enabled} onChange={(e) => void props.onSettings({ enabled: e.target.checked })} />
              <span />
              启用记忆
            </label>
            <label className={`switch ${props.settings.enabled ? '' : 'dim'}`}>
              <input
                type="checkbox"
                checked={props.settings.autoSave}
                disabled={!props.settings.enabled}
                onChange={(e) => void props.onSettings({ autoSave: e.target.checked })}
              />
              <span />
              自动记下
            </label>
            <p className="muted small">
              {!props.settings.enabled
                ? '关着：新对话不带记忆，Wren 也不会记新东西。'
                : props.settings.autoSave
                  ? 'Wren 觉得值得记的会直接记下，对话里能看到每一次。'
                  : 'Wren 每次要记、要改、要删，都先弹窗问你。'}
            </p>
          </div>
          <span className="spacer" />
          <button className="page-item" onClick={() => void api.open()} title={view?.dir}>
            <span className="page-item-name">打开文件夹</span>
          </button>
        </div>
        <div className="page-main">
          <button className="icon page-close" onClick={props.onClose} title="关闭">
            <IconX />
          </button>
          {err && <div className="detail-error">{err}</div>}
          {!view ? (
            <p className="muted">读取中…</p>
          ) : tab === 'rules' ? (
            <RulesEditor rules={view.rules} onSave={(t) => run(() => api.setRules(t))} />
          ) : (
            <Notes
              items={items}
              onAdd={(t, k) => run(() => api.add(t, k))}
              onUpdate={(id, t, k) => run(() => api.update(id, t, k))}
              onRemove={(id) => run(() => api.remove(id))}
              onClear={() => run(() => api.clear())}
              onOpenConversation={props.onOpenConversation}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function RulesEditor(props: { rules: string; onSave: (t: string) => Promise<boolean> }): React.JSX.Element {
  const [text, setText] = useState(props.rules)
  const [base, setBase] = useState(props.rules)
  const [saved, setSaved] = useState(false)
  // The file changed elsewhere (saved here, or edited by hand): follow it unless you are mid-edit.
  if (props.rules !== base) {
    setBase(props.rules)
    if (text === base) setText(props.rules)
  }
  const dirty = text !== props.rules
  return (
    <div className="detail mem-rules">
      <h2>你的规则</h2>
      <p className="muted small">写给 Wren 的长期要求，每个对话都会照着做，优先于它自己记下的内容。比如称呼、回答的语言和长短、常用的工具和网站。</p>
      <textarea
        className="mem-rules-text"
        value={text}
        placeholder={'例如：\n- 叫我 Rex，用中文回答，先给结论\n- 写代码默认 Go 后端、React + TypeScript 前端\n- 发邮件前一定先给我看草稿'}
        onChange={(e) => {
          setText(e.target.value)
          setSaved(false)
        }}
      />
      <div className="form-actions">
        <button
          className="btn primary"
          disabled={!dirty}
          onClick={() => void props.onSave(text).then((ok) => setSaved(ok))}
        >
          保存规则
        </button>
        {dirty && (
          <button className="btn" onClick={() => setText(props.rules)}>
            撤销修改
          </button>
        )}
        {saved && !dirty && <span className="muted small">已保存，下一条消息开始生效。</span>}
      </div>
    </div>
  )
}

function Notes(props: {
  items: MemoryItem[]
  onAdd: (text: string, kind: MemoryKind) => Promise<boolean>
  onUpdate: (id: string, text: string, kind: MemoryKind) => Promise<boolean>
  onRemove: (id: string) => Promise<boolean>
  onClear: () => Promise<boolean>
  onOpenConversation?: (id: string) => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const [kind, setKind] = useState<MemoryKind>('preference')
  const add = async (): Promise<void> => {
    if (!text.trim()) return
    if (await props.onAdd(text, kind)) setText('')
  }
  const sorted = [...props.items].sort((a, b) => b.updatedAt - a.updatedAt)
  return (
    <div className="detail mem-notes">
      <h2>Wren 记下的</h2>
      <p className="muted small">对话里你说过的偏好、你的情况和手上的事，Wren 记成一条条笔记。不对的改掉，不想让它记的删掉。</p>
      <div className="mem-add">
        <input
          value={text}
          placeholder="自己加一条，例如：周报每周五下午发"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void add()}
        />
        <KindSelect value={kind} onChange={setKind} />
        <button className="btn" disabled={!text.trim()} onClick={() => void add()}>
          <IconPlus size={14} /> 添加
        </button>
      </div>
      {!sorted.length && <div className="mem-empty muted">还没有记忆。在对话里说“记住……”，或者在上面自己加一条。</div>}
      {KINDS.map(({ kind: k, label }) => {
        const group = sorted.filter((i) => i.kind === k)
        if (!group.length) return null
        return (
          <div key={k} className="mem-group">
            <h3>
              {label} <span className="muted small">{group.length}</span>
            </h3>
            {group.map((it) => (
              <NoteRow key={it.id} item={it} {...props} />
            ))}
          </div>
        )
      })}
      {sorted.length > 0 && (
        <div className="form-actions mem-clear">
          <button
            className="btn danger"
            onClick={() => confirm(`删掉全部 ${sorted.length} 条记忆？你的规则会留着。`) && void props.onClear()}
          >
            <IconTrash size={13} /> 全部清空
          </button>
        </div>
      )}
    </div>
  )
}

function NoteRow(props: {
  item: MemoryItem
  onUpdate: (id: string, text: string, kind: MemoryKind) => Promise<boolean>
  onRemove: (id: string) => Promise<boolean>
  onOpenConversation?: (id: string) => void
}): React.JSX.Element {
  const it = props.item
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(it.text)
  const [kind, setKind] = useState(it.kind)
  if (editing)
    return (
      <div className="mem-row editing" id={`mem-${it.id}`}>
        <textarea value={text} rows={2} onChange={(e) => setText(e.target.value)} />
        <div className="mem-row-actions">
          <KindSelect value={kind} onChange={setKind} />
          <button
            className="btn small primary"
            disabled={!text.trim()}
            onClick={() => void props.onUpdate(it.id, text, kind).then((ok) => ok && setEditing(false))}
          >
            保存
          </button>
          <button
            className="btn small"
            onClick={() => {
              setText(it.text)
              setKind(it.kind)
              setEditing(false)
            }}
          >
            取消
          </button>
        </div>
      </div>
    )
  return (
    <div className="mem-row" id={`mem-${it.id}`}>
      <div className="mem-text">{it.text}</div>
      <div className="mem-meta muted small">
        {it.source === 'model' ? 'Wren 记的' : '你写的'} · {ymd(it.updatedAt)}
        {it.convId && props.onOpenConversation && (
          <>
            {' · '}
            <button className="link" onClick={() => props.onOpenConversation!(it.convId!)}>
              来自哪次对话
            </button>
          </>
        )}
      </div>
      <div className="mem-row-actions">
        <button className="btn small" onClick={() => setEditing(true)}>
          改
        </button>
        <button className="btn small danger" title="删掉这条" onClick={() => void props.onRemove(it.id)}>
          删
        </button>
      </div>
    </div>
  )
}

function KindSelect(props: { value: MemoryKind; onChange: (k: MemoryKind) => void }): React.JSX.Element {
  return (
    <select className="mem-kind" value={props.value} onChange={(e) => props.onChange(e.target.value as MemoryKind)} aria-label="类别">
      {KINDS.map((k) => (
        <option key={k.kind} value={k.kind}>
          {k.label}
        </option>
      ))}
    </select>
  )
}

