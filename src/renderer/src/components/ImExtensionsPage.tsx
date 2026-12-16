import { useState } from 'react'
import type { ImExtension, ImExtensionInput, ImSelectors } from '@shared/types'
import { IconPlus, IconTrash, IconX } from './icons'

const clean = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const SELECTOR_FIELDS: Array<{ key: keyof ImSelectors; label: string; required?: boolean }> = [
  { key: 'chatTitle', label: '聊天标题' },
  { key: 'message', label: '每条消息', required: true },
  { key: 'text', label: '消息文字', required: true },
  { key: 'sender', label: '发送人' },
  { key: 'time', label: '时间' },
  { key: 'outgoing', label: '我发出的消息' },
  { key: 'input', label: '输入框', required: true }
]

/**
 * IM extensions: one per chat web app. Each says where the app lives and how to read its chat.
 * Without selectors the generic reader is used, which works on many simple chat pages.
 */
export function ImExtensionsPage(props: { extensions: ImExtension[]; onOpen: (e: ImExtension) => void; onClose: () => void }): React.JSX.Element {
  const [sel, setSel] = useState<string>(props.extensions[0]?.id ?? 'add')
  const current = props.extensions.find((e) => e.id === sel)
  return (
    <div className="modal-back" onMouseDown={props.onClose}>
      <div className="page-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="page-side">
          <div className="page-title">IM 扩展</div>
          <p className="muted small">在右侧打开聊天网页版。Wren 读当前聊天、给回复建议，只会把文字放进输入框，发送由你来按。</p>
          {props.extensions.map((e) => (
            <button key={e.id} className={`page-item ${sel === e.id ? 'sel' : ''} ${e.enabled ? '' : 'dim'}`} onClick={() => setSel(e.id)}>
              <span className="im-glyph" style={{ background: e.color }}>
                {e.glyph}
              </span>
              <span className="page-item-name">{e.name}</span>
            </button>
          ))}
          <button className={`page-item add ${sel === 'add' ? 'sel' : ''}`} onClick={() => setSel('add')}>
            <IconPlus size={15} /> 添加聊天应用
          </button>
        </div>
        <div className="page-main">
          <button className="icon page-close" onClick={props.onClose} title="关闭">
            <IconX />
          </button>
          {sel === 'add' || !current ? (
            <ExtensionForm onDone={(id) => id && setSel(id)} />
          ) : (
            <ExtensionDetail key={current.id} ext={current} onOpen={() => props.onOpen(current)} onRemoved={() => setSel('add')} />
          )}
        </div>
      </div>
    </div>
  )
}

function ExtensionDetail({ ext, onOpen, onRemoved }: { ext: ImExtension; onOpen: () => void; onRemoved: () => void }): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [err, setErr] = useState('')
  return (
    <div className="detail">
      <div className="detail-head">
        <span className="im-glyph big" style={{ background: ext.color }}>
          {ext.glyph}
        </span>
        <div>
          <h2>{ext.name}</h2>
          <div className="muted small">{ext.homeUrl}</div>
        </div>
        <span className="spacer" />
        <label className="switch big" title={ext.enabled ? '停用' : '启用'}>
          <input
            type="checkbox"
            checked={ext.enabled}
            onChange={(e) => window.wren.im.setExtensionEnabled(ext.id, e.target.checked).catch((x) => setErr(clean(x)))}
          />
          <span />
        </label>
      </div>
      {ext.note && <p className="muted">{ext.note}</p>}
      <p>
        {ext.selectors ? '用专门的读取规则读聊天。' : '用通用读取方式：自动找聊天记录和输入框，适合大多数简单的聊天页面。'}
        {ext.builtin && ' 网站改版后如果读不到，可以在下面改读取规则。'}
      </p>
      <div className="form-actions">
        <button className="btn primary" disabled={!ext.enabled} onClick={onOpen}>
          在右侧打开
        </button>
        <button className="btn" onClick={() => setEditing(!editing)}>
          {editing ? '收起' : ext.builtin ? '读取规则' : '编辑'}
        </button>
        {!ext.builtin && (
          <button
            className="btn danger"
            onClick={() => confirm(`删除“${ext.name}”？`) && window.wren.im.removeExtension(ext.id).then(onRemoved).catch((x) => setErr(clean(x)))}
          >
            <IconTrash size={13} /> 删除
          </button>
        )}
      </div>
      {err && <div className="detail-error">{err}</div>}
      {editing && <ExtensionForm initial={ext} onDone={() => setEditing(false)} />}
    </div>
  )
}

function ExtensionForm({ initial, onDone }: { initial?: ImExtension; onDone: (id?: string) => void }): React.JSX.Element {
  const [name, setName] = useState(initial?.name ?? '')
  const [homeUrl, setHomeUrl] = useState(initial?.homeUrl ?? '')
  const [glyph, setGlyph] = useState(initial?.glyph ?? '')
  const [color, setColor] = useState(initial?.color ?? '#6b6259')
  const [useSel, setUseSel] = useState(!!initial?.selectors)
  const [sel, setSel] = useState<Record<string, string>>(() =>
    Object.fromEntries(SELECTOR_FIELDS.map((f) => [f.key, ((initial?.selectors?.[f.key] as string[] | undefined) ?? []).join('\n')]))
  )
  const [pre, setPre] = useState(!!initial?.selectors?.prePlainText)
  const [err, setErr] = useState('')

  const save = async (): Promise<void> => {
    setErr('')
    const lines = (k: string): string[] => (sel[k] ?? '').split('\n').map((x) => x.trim()).filter(Boolean)
    let selectors: ImSelectors | undefined
    if (useSel) {
      for (const f of SELECTOR_FIELDS) if (f.required && !lines(f.key).length) return setErr(`请填写“${f.label}”的选择器`)
      selectors = {
        chatTitle: lines('chatTitle'),
        message: lines('message'),
        text: lines('text'),
        input: lines('input'),
        ...(lines('sender').length ? { sender: lines('sender') } : {}),
        ...(lines('time').length ? { time: lines('time') } : {}),
        ...(lines('outgoing').length ? { outgoing: lines('outgoing') } : {}),
        ...(pre ? { prePlainText: true } : {})
      }
    }
    const input: ImExtensionInput = { name, homeUrl, glyph, color, selectors }
    try {
      if (initial) {
        await window.wren.im.updateExtension(initial.id, input)
        onDone(initial.id)
      } else onDone((await window.wren.im.addExtension(input)).id)
    } catch (e) {
      setErr(clean(e))
    }
  }

  const locked = !!initial?.builtin
  return (
    <div className="form">
      {!initial && <h2>添加聊天应用</h2>}
      <div className="form-row">
        <label className="narrow">
          图标字
          <input value={glyph} maxLength={2} disabled={locked} onChange={(e) => setGlyph(e.target.value)} />
        </label>
        <label className="narrow">
          颜色
          <input type="color" value={color} disabled={locked} onChange={(e) => setColor(e.target.value)} />
        </label>
        <label>
          名称
          <input value={name} disabled={locked} placeholder="例如 企业微信" onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <label>
        网页版地址
        <input value={homeUrl} disabled={locked} placeholder="https://chat.example.com/" onChange={(e) => setHomeUrl(e.target.value)} />
      </label>
      <label className="check-row">
        <input type="checkbox" checked={useSel} onChange={(e) => setUseSel(e.target.checked)} />
        <span>用 CSS 选择器指定怎么读（不勾就用通用读取）</span>
      </label>
      {useSel && (
        <>
          <p className="muted small">每项可以写多个选择器，每行一个，按顺序尝试。“每条消息”匹配消息行，“消息文字”在消息行里面找。</p>
          {SELECTOR_FIELDS.map((f) => (
            <label key={f.key}>
              {f.label}
              {f.required ? ' *' : ''}
              <textarea rows={2} value={sel[f.key]} spellCheck={false} onChange={(e) => setSel({ ...sel, [f.key]: e.target.value })} />
            </label>
          ))}
          <label className="check-row">
            <input type="checkbox" checked={pre} onChange={(e) => setPre(e.target.checked)} />
            <span>从 data-pre-plain-text 读发送人和时间（WhatsApp 网页版的写法）</span>
          </label>
        </>
      )}
      {err && <div className="detail-error">{err}</div>}
      <div className="form-actions">
        <span className="spacer" />
        {initial && (
          <button className="btn" onClick={() => onDone()}>
            取消
          </button>
        )}
        <button className="btn primary" onClick={() => void save()}>
          {initial ? '保存' : '添加'}
        </button>
      </div>
    </div>
  )
}
