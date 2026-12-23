import { useState } from 'react'
import type { ConversationSummary, ImExtension, PluginView } from '@shared/types'
import { IconChats, IconClock, IconEdit, IconGear, IconMemory, IconPlug, IconPlus, IconSearch, IconSidebar, IconTrash } from './icons'

function groupByDate(list: ConversationSummary[]): Array<[string, ConversationSummary[]]> {
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const day = 86400000
  const groups: Record<string, ConversationSummary[]> = {}
  const order = ['今天', '昨天', '7 天内', '30 天内', '更早']
  for (const c of list) {
    const k =
      c.updatedAt >= start ? '今天' : c.updatedAt >= start - day ? '昨天' : c.updatedAt >= start - 7 * day ? '7 天内' : c.updatedAt >= start - 30 * day ? '30 天内' : '更早'
    ;(groups[k] ??= []).push(c)
  }
  return order.filter((k) => groups[k]).map((k) => [k, groups[k]])
}

export const STATUS_LABEL: Record<string, string> = { connected: '已连接', connecting: '连接中', error: '出错', off: '已关闭' }

/**
 * Left side, in the style of the ChatGPT and Claude Mac apps: collapsible, with new chat, search,
 * plugins and chat apps on top and conversations grouped by date below.
 */
export function Sidebar(props: {
  collapsed: boolean
  onToggle: () => void
  list: ConversationSummary[]
  currentId?: string
  running: Set<string>
  plugins: PluginView[]
  imExtensions: ImExtension[]
  onNew: () => void
  onOpen: (id: string) => void
  onDelete: (c: ConversationSummary) => void
  onSearch: () => void
  onPlugins: (pluginId?: string) => void
  onImExtensions: () => void
  onOpenIm: (ext: ImExtension) => void
  onSettings: () => void
  onMemory: () => void
  onScheduler: () => void
}): React.JSX.Element {
  const ims = props.imExtensions.filter((e) => e.enabled)
  if (props.collapsed)
    return (
      <nav className="sidebar rail">
        <div className="rail-top drag" />
        <button className="rail-btn" title="展开侧边栏（⌘⇧S）" onClick={props.onToggle}>
          <IconSidebar />
        </button>
        <button className="rail-btn" title="新对话（⌘N）" onClick={props.onNew}>
          <IconEdit />
        </button>
        <button className="rail-btn" title="搜索对话（⌘K）" onClick={props.onSearch}>
          <IconSearch />
        </button>
        <button className="rail-btn" title="插件" onClick={() => props.onPlugins()}>
          <IconPlug />
        </button>
        <button className="rail-btn" title="IM 扩展" onClick={props.onImExtensions}>
          <IconChats />
        </button>
        <button className="rail-btn" title="记忆" onClick={props.onMemory}>
          <IconMemory />
        </button>
        <button className="rail-btn" title="定时任务" onClick={props.onScheduler}>
          <IconClock />
        </button>
        <div className="rail-ims">
          {ims.slice(0, 6).map((e) => (
            <button key={e.id} className="rail-im" title={`在右侧打开 ${e.name}`} style={{ background: e.color }} onClick={() => props.onOpenIm(e)}>
              {e.glyph}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <button className="rail-btn" title="设置" onClick={props.onSettings}>
          <IconGear />
        </button>
      </nav>
    )

  return (
    <nav className="sidebar">
      <div className="sidebar-top drag">
        <span className="spacer" />
        <button className="icon" title="收起侧边栏（⌘⇧S）" onClick={props.onToggle}>
          <IconSidebar />
        </button>
      </div>
      <div className="side-nav">
        <button className="side-item" onClick={props.onNew}>
          <IconEdit /> <span>新对话</span> <kbd>⌘N</kbd>
        </button>
        <button className="side-item" onClick={props.onSearch}>
          <IconSearch /> <span>搜索对话</span> <kbd>⌘K</kbd>
        </button>
        <button className="side-item" onClick={props.onMemory}>
          <IconMemory /> <span>记忆</span>
        </button>
        <button className="side-item" onClick={props.onScheduler}>
          <IconClock /> <span>定时任务</span>
        </button>
      </div>

      <div className="side-scroll">
        <div className="side-section">
          <div className="side-head">
            <span>插件</span>
            <button className="icon tiny" title="添加插件" onClick={() => props.onPlugins('add')}>
              <IconPlus size={15} />
            </button>
          </div>
          {props.plugins.length === 0 && (
            <button className="side-item muted" onClick={() => props.onPlugins('add')}>
              <IconPlug /> <span>添加第一个插件</span>
            </button>
          )}
          {props.plugins.map((p) => (
            <button key={p.id} className="side-item" onClick={() => props.onPlugins(p.id)} title={`${p.name} · ${STATUS_LABEL[p.status.state]}`}>
              <span className="plugin-icon">{p.icon}</span>
              <span>{p.name}</span>
              <span className={`status-dot ${p.status.state}`} />
            </button>
          ))}
        </div>

        <div className="side-section">
          <div className="side-head">
            <span>聊天应用</span>
            <button className="icon tiny" title="管理 IM 扩展" onClick={props.onImExtensions}>
              <IconPlus size={15} />
            </button>
          </div>
          {ims.map((e) => (
            <button key={e.id} className="side-item" onClick={() => props.onOpenIm(e)} title={`在右侧打开 ${e.name}`}>
              <span className="im-glyph" style={{ background: e.color }}>
                {e.glyph}
              </span>
              <span>{e.name}</span>
            </button>
          ))}
        </div>

        {groupByDate(props.list).map(([label, items]) => (
          <div className="side-section" key={label}>
            <div className="side-head">
              <span>{label}</span>
            </div>
            {items.map((c) => (
              <div key={c.id} className={`conv ${c.id === props.currentId ? 'active' : ''}`} onClick={() => props.onOpen(c.id)}>
                <span className="conv-title">{c.title}</span>
                {props.running.has(c.id) && <span className="conv-dot" />}
                <button
                  className="conv-del"
                  title="删除"
                  onClick={(e) => {
                    e.stopPropagation()
                    props.onDelete(c)
                  }}
                >
                  <IconTrash size={14} />
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>

      <button className="side-item side-bottom" onClick={props.onSettings}>
        <IconGear /> <span>设置</span>
      </button>
    </nav>
  )
}

export function SearchDialog(props: { list: ConversationSummary[]; onOpen: (id: string) => void; onClose: () => void }): React.JSX.Element {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const hits = props.list.filter((c) => c.title.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 30)
  return (
    <div className="modal-back" onMouseDown={props.onClose}>
      <div className="search-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="search-row">
          <IconSearch />
          <input
            autoFocus
            value={q}
            placeholder="搜索对话…"
            onChange={(e) => {
              setQ(e.target.value)
              setSel(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') props.onClose()
              if (e.key === 'ArrowDown') setSel((s) => Math.min(hits.length - 1, s + 1))
              if (e.key === 'ArrowUp') setSel((s) => Math.max(0, s - 1))
              if (e.key === 'Enter' && hits[sel] && !e.nativeEvent.isComposing) {
                props.onOpen(hits[sel].id)
                props.onClose()
              }
            }}
          />
        </div>
        <div className="search-hits">
          {hits.map((c, i) => (
            <button
              key={c.id}
              className={`search-hit ${i === sel ? 'sel' : ''}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => {
                props.onOpen(c.id)
                props.onClose()
              }}
            >
              <span>{c.title}</span>
              <span className="muted">{new Date(c.updatedAt).toLocaleDateString()}</span>
            </button>
          ))}
          {hits.length === 0 && <div className="muted pad">没有找到</div>}
        </div>
      </div>
    </div>
  )
}
