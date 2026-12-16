import { useEffect, useState } from 'react'
import type { CatalogEntry, ImportCandidate, PluginInput, PluginTransport, PluginView, ToolPolicy } from '@shared/types'
import { STATUS_LABEL } from './Sidebar'
import { IconPlus, IconReload, IconTrash, IconX } from './icons'

const clean = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/**
 * Plugins, the way Claude Desktop does connectors: each plugin is an MCP server (local command or
 * remote URL). Installed ones on the left, details or the add gallery on the right.
 */
export function PluginsPage(props: { plugins: PluginView[]; initial?: string; onClose: () => void }): React.JSX.Element {
  const [sel, setSel] = useState<string>(props.initial && props.initial !== 'add' ? props.initial : props.plugins.length && props.initial !== 'add' ? props.plugins[0].id : 'add')
  const current = props.plugins.find((p) => p.id === sel)
  useEffect(() => {
    if (sel !== 'add' && !current) setSel(props.plugins[0]?.id ?? 'add')
  }, [props.plugins, sel, current])

  return (
    <div className="modal-back" onMouseDown={props.onClose}>
      <div className="page-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="page-side">
          <div className="page-title">插件</div>
          <p className="muted small">插件用的是 MCP 格式，和 Claude Desktop、Cursor 通用。</p>
          {props.plugins.map((p) => (
            <button key={p.id} className={`page-item ${sel === p.id ? 'sel' : ''}`} onClick={() => setSel(p.id)}>
              <span className="plugin-icon">{p.icon}</span>
              <span className="page-item-name">{p.name}</span>
              <span className={`status-dot ${p.status.state}`} />
            </button>
          ))}
          <button className={`page-item add ${sel === 'add' ? 'sel' : ''}`} onClick={() => setSel('add')}>
            <IconPlus size={15} /> 添加插件
          </button>
        </div>
        <div className="page-main">
          <button className="icon page-close" onClick={props.onClose} title="关闭">
            <IconX />
          </button>
          {sel === 'add' || !current ? <AddPlugin onAdded={(id) => setSel(id)} /> : <PluginDetail key={current.id} p={current} />}
        </div>
      </div>
    </div>
  )
}

function PluginDetail({ p }: { p: PluginView }): React.JSX.Element {
  const [err, setErr] = useState('')
  const [editing, setEditing] = useState(false)
  const [showLog, setShowLog] = useState(false)
  const run = (f: () => Promise<unknown>): void => {
    setErr('')
    f().catch((e) => setErr(clean(e)))
  }
  return (
    <div className="detail">
      <div className="detail-head">
        <span className="plugin-icon big">{p.icon}</span>
        <div>
          <h2>{p.name}</h2>
          <div className="muted small">
            {p.transport === 'stdio' ? `${p.command} ${p.args.join(' ')}` : p.url}
          </div>
        </div>
        <span className="spacer" />
        <label className="switch big" title={p.enabled ? '关闭插件' : '打开插件'}>
          <input type="checkbox" checked={p.enabled} onChange={(e) => run(() => window.wren.plugins.setEnabled(p.id, e.target.checked))} />
          <span />
        </label>
      </div>
      {p.description && <p>{p.description}</p>}
      <div className="detail-status">
        <span className={`status-dot ${p.status.state}`} /> {STATUS_LABEL[p.status.state]}
        {p.status.server && <span className="muted"> · {p.status.server.name} {p.status.server.version}</span>}
        <span className="spacer" />
        <button className="btn small" onClick={() => run(() => window.wren.plugins.reconnect(p.id))} disabled={!p.enabled}>
          <IconReload size={13} /> 重新连接
        </button>
        <button className="btn small" onClick={() => setEditing(!editing)}>
          编辑
        </button>
        <button
          className="btn small danger"
          onClick={() => confirm(`删除插件“${p.name}”？`) && run(() => window.wren.plugins.remove(p.id))}
        >
          <IconTrash size={13} /> 删除
        </button>
      </div>
      {p.status.error && <div className="detail-error">{p.status.error}</div>}
      {err && <div className="detail-error">{err}</div>}
      {editing && <PluginForm initial={p} onDone={() => setEditing(false)} />}

      <h3>工具（{p.status.tools.length}）</h3>
      <p className="muted small">“先问我”会在每个对话第一次用这个工具时弹窗确认。只读工具默认直接允许。</p>
      <div className="tools-list">
        {p.status.tools.map((t) => (
          <div key={t.name} className="tool-row">
            <div className="tool-row-text">
              <span className="tool-name">
                {t.title ?? t.name} {t.readOnly && <span className="tag">只读</span>}
              </span>
              <span className="muted small">{t.description}</span>
            </div>
            <select value={t.policy} onChange={(e) => run(() => window.wren.plugins.setToolPolicy(p.id, t.name, e.target.value as ToolPolicy))}>
              <option value="allow">直接允许</option>
              <option value="ask">先问我</option>
              <option value="off">不用</option>
            </select>
          </div>
        ))}
        {p.status.tools.length === 0 && <div className="muted small">{p.enabled ? '连上后会列出工具。' : '打开插件后会列出工具。'}</div>}
      </div>
      {p.status.log.length > 0 && (
        <>
          <button className="link" onClick={() => setShowLog(!showLog)}>
            {showLog ? '隐藏日志' : '查看日志'}
          </button>
          {showLog && <pre className="log">{p.status.log.join('\n')}</pre>}
        </>
      )}
    </div>
  )
}

function AddPlugin({ onAdded }: { onAdded: (id: string) => void }): React.JSX.Element {
  const [catalog, setCatalog] = useState<CatalogEntry[]>([])
  const [entry, setEntry] = useState<CatalogEntry | null>(null)
  const [mode, setMode] = useState<'gallery' | 'custom' | 'import'>('gallery')
  useEffect(() => void window.wren.plugins.catalog().then(setCatalog), [])

  if (entry) return <CatalogForm entry={entry} onBack={() => setEntry(null)} onAdded={onAdded} />
  return (
    <div className="detail">
      <h2>添加插件</h2>
      <div className="seg">
        <button className={mode === 'gallery' ? 'on' : ''} onClick={() => setMode('gallery')}>
          常用
        </button>
        <button className={mode === 'custom' ? 'on' : ''} onClick={() => setMode('custom')}>
          自定义
        </button>
        <button className={mode === 'import' ? 'on' : ''} onClick={() => setMode('import')}>
          导入
        </button>
      </div>
      {mode === 'gallery' && (
        <div className="gallery">
          {catalog.map((c) => (
            <button key={c.id} className="gallery-card" onClick={() => setEntry(c)}>
              <span className="plugin-icon big">{c.icon}</span>
              <span className="gallery-name">{c.name}</span>
              <span className="muted small">{c.description}</span>
              {c.requires && <span className="tag">需要 {c.requires}</span>}
            </button>
          ))}
        </div>
      )}
      {mode === 'custom' && <PluginForm onDone={(id) => id && onAdded(id)} />}
      {mode === 'import' && <ImportPlugins onDone={(id) => id && onAdded(id)} />}
    </div>
  )
}

function CatalogForm({ entry, onBack, onAdded }: { entry: CatalogEntry; onBack: () => void; onAdded: (id: string) => void }): React.JSX.Element {
  const [values, setValues] = useState<Record<string, string>>({})
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <div className="detail">
      <button className="link" onClick={onBack}>
        ‹ 返回
      </button>
      <div className="detail-head">
        <span className="plugin-icon big">{entry.icon}</span>
        <div>
          <h2>{entry.name}</h2>
          <div className="muted small">{entry.transport === 'stdio' ? `${entry.command} ${(entry.args ?? []).join(' ')}` : entry.url}</div>
        </div>
      </div>
      <p>{entry.description}</p>
      {entry.requires && <p className="muted small">需要先在电脑上装好 {entry.requires}。</p>}
      <div className="form">
        {(entry.fields ?? []).map((f) => (
          <label key={f.key}>
            {f.label}
            <input
              type={f.secret ? 'password' : 'text'}
              placeholder={f.placeholder}
              value={values[f.key] ?? ''}
              onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
            />
          </label>
        ))}
      </div>
      {err && <div className="detail-error">{err}</div>}
      <div className="form-actions">
        <a className="link" href={entry.homepage} target="_blank" rel="noreferrer">
          说明
        </a>
        <span className="spacer" />
        <button
          className="btn primary"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            setErr('')
            window.wren.plugins
              .addFromCatalog(entry.id, values)
              .then((p) => onAdded(p.id))
              .catch((e) => setErr(clean(e)))
              .finally(() => setBusy(false))
          }}
        >
          添加
        </button>
      </div>
    </div>
  )
}

type Pair = { key: string; value: string; stored?: boolean }

function PluginForm({ initial, onDone }: { initial?: PluginView; onDone: (id?: string) => void }): React.JSX.Element {
  const [name, setName] = useState(initial?.name ?? '')
  const [icon, setIcon] = useState(initial?.icon ?? '🧩')
  const [transport, setTransport] = useState<PluginTransport>(initial?.transport ?? 'stdio')
  const [command, setCommand] = useState(initial?.command ?? '')
  const [args, setArgs] = useState((initial?.args ?? []).join('\n'))
  const [url, setUrl] = useState(initial?.url ?? '')
  const [env, setEnv] = useState<Pair[]>((initial?.envKeys ?? []).map((k) => ({ key: k, value: '', stored: true })))
  const [headers, setHeaders] = useState<Pair[]>((initial?.headerKeys ?? []).map((k) => ({ key: k, value: '', stored: true })))
  const [err, setErr] = useState('')

  const toMap = (pairs: Pair[], storedKeys: string[]): Record<string, string | null> => {
    const m: Record<string, string | null> = {}
    for (const p of pairs) if (p.key.trim()) m[p.key.trim()] = p.stored && !p.value ? null : p.value
    // Keys removed from the list are dropped.
    for (const k of storedKeys) if (!(k in m)) m[k] = ''
    return m
  }

  const save = async (): Promise<void> => {
    setErr('')
    const input: PluginInput = {
      name,
      icon,
      transport,
      command: command.trim(),
      args: args.split('\n').map((a) => a.trim()).filter(Boolean),
      url: url.trim(),
      env: toMap(env, initial?.envKeys ?? []),
      headers: toMap(headers, initial?.headerKeys ?? [])
    }
    try {
      if (initial) {
        await window.wren.plugins.update(initial.id, input)
        onDone(initial.id)
      } else onDone((await window.wren.plugins.add(input)).id)
    } catch (e) {
      setErr(clean(e))
    }
  }

  const pairs = (list: Pair[], set: (p: Pair[]) => void, keyPh: string): React.JSX.Element => (
    <div className="pairs">
      {list.map((p, i) => (
        <div key={i} className="pair">
          <input value={p.key} placeholder={keyPh} onChange={(e) => set(list.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
          <input
            type="password"
            value={p.value}
            placeholder={p.stored ? '已保存（留空不变）' : '值'}
            onChange={(e) => set(list.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
          />
          <button className="icon tiny" onClick={() => set(list.filter((_, j) => j !== i))}>
            <IconX size={13} />
          </button>
        </div>
      ))}
      <button className="link" onClick={() => set([...list, { key: '', value: '' }])}>
        + 添加一项
      </button>
    </div>
  )

  return (
    <div className="form">
      <div className="form-row">
        <label className="narrow">
          图标
          <input value={icon} maxLength={2} onChange={(e) => setIcon(e.target.value)} />
        </label>
        <label>
          名称
          <input value={name} placeholder="例如 GitHub" onChange={(e) => setName(e.target.value)} />
        </label>
      </div>
      <div className="seg">
        <button className={transport === 'stdio' ? 'on' : ''} onClick={() => setTransport('stdio')}>
          本地命令
        </button>
        <button className={transport === 'http' ? 'on' : ''} onClick={() => setTransport('http')}>
          远程地址
        </button>
      </div>
      {transport === 'stdio' ? (
        <>
          <label>
            命令
            <input value={command} placeholder="npx" onChange={(e) => setCommand(e.target.value)} />
          </label>
          <label>
            参数（每行一个）
            <textarea rows={3} value={args} placeholder={'-y\n@modelcontextprotocol/server-memory'} onChange={(e) => setArgs(e.target.value)} />
          </label>
          <div className="form-label">环境变量（加密保存）</div>
          {pairs(env, setEnv, 'API_KEY')}
        </>
      ) : (
        <>
          <label>
            地址
            <input value={url} placeholder="https://example.com/mcp" onChange={(e) => setUrl(e.target.value)} />
          </label>
          <div className="form-label">请求头（加密保存）</div>
          {pairs(headers, setHeaders, 'Authorization')}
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

function ImportPlugins({ onDone }: { onDone: (id?: string) => void }): React.JSX.Element {
  const [json, setJson] = useState('')
  const [cands, setCands] = useState<ImportCandidate[] | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [err, setErr] = useState('')
  const load = (src?: string): void => {
    setErr('')
    window.wren.plugins
      .importCandidates(src)
      .then((c) => {
        setCands(c)
        setPicked(new Set(c.filter((x) => !x.exists).map((x) => x.name)))
      })
      .catch((e) => setErr(clean(e)))
  }
  const add = async (): Promise<void> => {
    let last: string | undefined
    try {
      for (const c of cands ?? []) if (picked.has(c.name)) last = (await window.wren.plugins.add(c.input)).id
      onDone(last)
    } catch (e) {
      setErr(clean(e))
    }
  }
  return (
    <div className="form">
      <p className="muted small">从 Claude Desktop 的配置读取，或粘贴 mcpServers 格式的 JSON（Claude Desktop、Cursor、VS Code 都用这个格式）。</p>
      <div className="form-actions">
        <button className="btn" onClick={() => load()}>
          从 Claude Desktop 读取
        </button>
      </div>
      <label>
        或粘贴 JSON
        <textarea rows={6} value={json} placeholder={'{\n  "mcpServers": {\n    "memory": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"] }\n  }\n}'} onChange={(e) => setJson(e.target.value)} />
      </label>
      <div className="form-actions">
        <button className="btn" disabled={!json.trim()} onClick={() => load(json)}>
          解析
        </button>
      </div>
      {err && <div className="detail-error">{err}</div>}
      {cands && (
        <>
          {cands.length === 0 && <div className="muted">没有找到插件。</div>}
          {cands.map((c) => (
            <label key={c.name} className="check-row">
              <input
                type="checkbox"
                disabled={c.exists}
                checked={picked.has(c.name)}
                onChange={(e) => {
                  const n = new Set(picked)
                  if (e.target.checked) n.add(c.name)
                  else n.delete(c.name)
                  setPicked(n)
                }}
              />
              <span>{c.name}</span>
              <span className="muted small">{c.input.transport === 'stdio' ? `${c.input.command} ${(c.input.args ?? []).join(' ')}` : c.input.url}</span>
              {c.exists && <span className="tag">已添加</span>}
            </label>
          ))}
          {cands.length > 0 && (
            <div className="form-actions">
              <span className="spacer" />
              <button className="btn primary" disabled={!picked.size} onClick={() => void add()}>
                添加 {picked.size} 个
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
