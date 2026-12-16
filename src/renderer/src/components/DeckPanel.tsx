import { useState } from 'react'
import type { DeckAnalysis, DeckEdit, DeckIssue, DeckSlot, DeckSource, DeckWriteResult } from '@shared/types'
import { IconCheck, IconFolder, IconPage, IconPlus, IconX } from './icons'

const cleanErr = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const base = (p: string): string => p.split(/[\\/]/).pop() ?? p

const STATUS: Record<DeckSlot['status'], string> = {
  changed: '已更新',
  same: '不变',
  kept: '保留原值',
  missing: '数据缺',
  unmapped: '没对上数据',
  error: '出错'
}
const FROM: Record<NonNullable<DeckSlot['formulaFrom']>, string> = { auto: '按规则', model: '模型对应', user: '你写的', text: '手填', sop: '按 SOP' }
const FN: Record<string, string> = { sum: '合计', avg: '日均', min: '最小', max: '最大', first: '首日', last: '末日', count: '天数' }

function fmtNum(v: number): string {
  if (Math.abs(v) >= 1000) return Math.round(v).toLocaleString('en-US')
  return String(Math.round(v * 10000) / 10000)
}

/**
 * 更新 PPT 指标页: recompute the numbers on one slide from the data, show where each new number
 * comes from and what the checks found, then save a new editable .pptx beside the original.
 */
export function DeckPanel(props: { onSummarize?: () => void } = {}): React.JSX.Element {
  const [pptx, setPptx] = useState<string | null>(null)
  const [data, setData] = useState<string[]>([])
  const [slide, setSlide] = useState('变现效率')
  const [a, setA] = useState<DeckAnalysis | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [focus, setFocus] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ id: string; mode: 'formula' | 'text'; value: string } | null>(null)
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null)
  const [saved, setSaved] = useState<DeckWriteResult | null>(null)

  const run = async (fn: () => Promise<DeckAnalysis | null | void>): Promise<void> => {
    setBusy(true)
    setErr('')
    try {
      const r = await fn()
      if (r) {
        setA(r)
        setSaved(null)
      }
    } catch (e) {
      setErr(cleanErr(e))
    } finally {
      setBusy(false)
    }
  }
  const analyze = (): Promise<void> => run(() => window.wren.deck.analyze({ pptx: pptx!, data, slide: slide.trim() || undefined }))
  const edit = (e: DeckEdit): Promise<void> => run(() => window.wren.deck.edit(a!.id, e))

  const write = async (saveAs: boolean): Promise<void> => {
    setBusy(true)
    setErr('')
    try {
      const r = await window.wren.deck.write(a!.id, saveAs)
      if (r) setSaved(r)
    } catch (e) {
      setErr(cleanErr(e))
    } finally {
      setBusy(false)
    }
  }

  const blocks = a?.issues.filter((i) => i.level === 'block') ?? []
  const warns = a?.issues.filter((i) => i.level === 'warn') ?? []
  const shown = a?.slots.filter((s) => s.status !== 'same' || s.kind === 'word') ?? []
  const same = a?.slots.filter((s) => s.status === 'same' && s.kind !== 'word') ?? []

  const jump = (i: DeckIssue): void => {
    if (!i.slot) return
    setFocus(i.slot)
    document.getElementById(`deck-slot-${i.slot}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  return (
    <div className="deck">
      <div className="deck-inner">
        <div className="deck-title">
          <IconPage size={18} />
          <span>更新 PPT 指标页</span>
        </div>
        <div className="deck-sub">按数据重算一页上的数字，每个新数字标出处和算法。保存时另存新文件，原文件不动。</div>

        <div className="deck-inputs">
          <div className="deck-row">
            <span className="deck-k">PPT</span>
            <button className="btn small" disabled={busy} onClick={() => void window.wren.deck.pickPptx().then((p) => p && (setPptx(p), setA(null)))}>
              {pptx ? base(pptx) : '选 .pptx 文件'}
            </button>
            <span className="deck-k">页</span>
            <input className="deck-input" value={slide} onChange={(e) => setSlide(e.target.value)} placeholder="页标题或页码" />
          </div>
          <div className="deck-row">
            <span className="deck-k">数据</span>
            {data.map((p) => (
              <span key={p} className="deck-file">
                {base(p)}
                <button className="g-link" title="去掉" onClick={() => (setData(data.filter((x) => x !== p)), setA(null))}>
                  <IconX size={11} />
                </button>
              </span>
            ))}
            <button
              className="btn small"
              disabled={busy}
              onClick={() => void window.wren.deck.pickData().then((ps) => ps.length && (setData([...new Set([...data, ...ps])]), setA(null)))}
            >
              <IconPlus size={13} /> {data.length ? '再加' : '选 .csv / .xlsx'}
            </button>
          </div>
          <div className="deck-row">
            <button className="btn small primary" disabled={busy || !pptx || !data.length} onClick={() => void analyze()}>
              {busy && !a ? '正在分析…' : a ? '重新分析' : '分析'}
            </button>
            {busy && (
              <button className="btn small" onClick={() => void window.wren.deck.cancel()}>
                停止
              </button>
            )}
          </div>
        </div>

        {err && <div className="g-banner bad">{err}</div>}

        {a && (
          <>
            <div className="deck-head">
              <b>{a.slideTitle}</b>
              <span className="muted">
                {a.pptxName} · 第 {a.slideIndex} 页 · {a.slots.length} 处数字和文字
              </span>
            </div>
            {a.sop && (
              <div className="g-banner ok">
                按 SOP「{a.sop.title}」套用了 {a.sop.applied} 个公式，数字按新数据重算。不对的地方可以照常改。
              </div>
            )}

            <div className="g-section">
              <div className="g-h">统计周期</div>
              {period ? (
                <div className="deck-row">
                  <input className="deck-input date" type="date" value={period.from} onChange={(e) => setPeriod({ ...period, from: e.target.value })} />
                  <span>至</span>
                  <input className="deck-input date" type="date" value={period.to} onChange={(e) => setPeriod({ ...period, to: e.target.value })} />
                  <button
                    className="btn small"
                    onClick={() => {
                      const n = (Date.parse(period.to) - Date.parse(period.from)) / 864e5 + 1
                      const day = (d: string, k: number): string => new Date(Date.parse(d) + k * 864e5).toISOString().slice(0, 10)
                      void edit({ kind: 'period', period: { ...period, prevFrom: day(period.from, -n), prevTo: day(period.from, -1) } }).then(() => setPeriod(null))
                    }}
                  >
                    用这个周期
                  </button>
                  <button className="g-link" onClick={() => setPeriod(null)}>
                    取消
                  </button>
                </div>
              ) : (
                <div className="deck-row">
                  {a.period ? (
                    <span>
                      本期 {a.period.from} 至 {a.period.to}
                      {a.period.prevFrom ? `，对比 ${a.period.prevFrom} 至 ${a.period.prevTo}` : '，没有上期可比'}
                    </span>
                  ) : (
                    <span className="g-issue block">数据里找不到日期</span>
                  )}
                  <button className="g-link" onClick={() => setPeriod({ from: a.period?.from ?? '', to: a.period?.to ?? '' })}>
                    改周期
                  </button>
                </div>
              )}
            </div>

            <div className={`g-gate ${a.ok ? 'ok' : 'bad'}`}>
              <div className="g-gate-head">
                {a.ok ? <IconCheck size={14} /> : <IconX size={14} />}
                {a.ok ? `检查通过：${a.changed} 处会更新${warns.length ? `，${warns.length} 条提醒` : ''}` : `${blocks.length} 处要先处理，才能保存`}
              </div>
              {[...blocks, ...warns].map((i, k) => (
                <div key={k} className={`g-issue ${i.level} ${i.slot ? 'click' : ''}`} onClick={() => jump(i)}>
                  {i.text}
                </div>
              ))}
            </div>

            <div className="g-section">
              <div className="g-h">输入数据</div>
              {a.data.map((d) => (
                <div key={d.path} className={`g-card ${d.removed ? 'gone' : ''}`}>
                  <div className="g-card-head">
                    <IconFolder size={13} />
                    <span className="g-card-label">{d.name}</span>
                    <span className="g-lines">
                      {d.rows} 行{d.from ? ` · ${d.from} 至 ${d.to}` : ' · 没有日期列'}
                      {d.daily ? ' · 按天' : ''}
                    </span>
                    <span style={{ flex: 1 }} />
                    {a.data.length > 1 && (
                      <button className="g-link" onClick={() => void edit({ kind: 'removeData', path: d.path, removed: !d.removed })}>
                        {d.removed ? '恢复' : '摘除'}
                      </button>
                    )}
                  </div>
                  <div className="g-excerpt">列：{d.columns.join('、')}</div>
                </div>
              ))}
            </div>

            <div className="g-section">
              <div className="g-h">改动 · {shown.length}</div>
              {shown.map((s) => (
                <SlotRow
                  key={s.id}
                  s={s}
                  focus={focus === s.id}
                  busy={busy}
                  editing={editing?.id === s.id ? editing : null}
                  onFocus={() => setFocus(focus === s.id ? null : s.id)}
                  onEdit={setEditing}
                  onApply={(e) => void edit(e).then(() => setEditing(null))}
                />
              ))}
              {same.length > 0 && (
                <div className="deck-same">
                  和原来一样：{same.map((s) => `${s.label} ${s.oldText}`).join('；')}
                </div>
              )}
            </div>

            {saved ? (
              <div className={`g-banner ${saved.mismatches.length ? 'bad' : 'ok'}`}>
                <span>
                  已另存为 <b>{saved.name}</b>，读回核对 {saved.verified}/{saved.changed} 处改动
                  {saved.untouchedSlides ? '，其他页没动' : ''}。原文件没改。
                </span>
                {saved.mismatches.map((m, k) => (
                  <span key={k}>{m}</span>
                ))}
                <div className="deck-row">
                  <button className="btn small" onClick={() => void window.wren.deck.open(saved.path)}>
                    打开
                  </button>
                  <button className="btn small" onClick={() => void window.wren.deck.open(saved.path, true)}>
                    在文件夹中显示
                  </button>
                  {props.onSummarize && (
                    <button className="btn small" title="把这次的公式和你的修改存成 SOP，下次一键重算" onClick={props.onSummarize}>
                      总结成 SOP
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="deck-row deck-save">
                <button className="btn small primary" disabled={busy || !a.ok} onClick={() => void write(false)}>
                  另存为新 PPT
                </button>
                <button className="btn small" disabled={busy || !a.ok} onClick={() => void write(true)}>
                  另存到…
                </button>
                <span className="muted">{a.ok ? '存到原文件旁边，文件名带新日期' : '先处理上面标红的地方'}</span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function SlotRow(props: {
  s: DeckSlot
  focus: boolean
  busy: boolean
  editing: { id: string; mode: 'formula' | 'text'; value: string } | null
  onFocus: () => void
  onEdit: (e: { id: string; mode: 'formula' | 'text'; value: string } | null) => void
  onApply: (e: DeckEdit) => void
}): React.JSX.Element {
  const { s, editing } = props
  const blocked = s.issues.some((i) => i.level === 'block')
  const cls = blocked ? 'blocked' : s.issues.length ? 'unsupported' : ''
  if (s.kind === 'word') {
    return (
      <div id={`deck-slot-${s.id}`} className={`g-card deck-slot ${cls} ${props.focus ? 'on' : ''}`}>
        <div className="deck-slot-head">
          <span className="g-dot" />
          <span className="deck-label">{s.label}</span>
          <span style={{ flex: 1 }} />
          <button className="btn small" disabled={props.busy} onClick={() => props.onApply({ kind: 'accept', slot: s.id, accept: !s.accepted })}>
            {s.accepted ? '退回原词' : '改词'}
          </button>
        </div>
        <div className="g-excerpt">{s.context}</div>
        {s.issues.map((i, k) => (
          <div key={k} className="g-claim-issue">
            {i.text}
          </div>
        ))}
      </div>
    )
  }
  return (
    <div id={`deck-slot-${s.id}`} className={`g-card deck-slot ${cls} ${props.focus ? 'on' : ''}`}>
      <div className="deck-slot-head" onClick={props.onFocus}>
        <span className="g-dot" />
        <span className="deck-label">{s.label}</span>
        <span className="deck-diff">
          <s>{s.oldText}</s> → <b>{s.newText ?? '?'}</b>
        </span>
        <span className={`deck-status ${s.status}`}>{STATUS[s.status]}</span>
      </div>
      {s.formula && (
        <div className="deck-formula">
          <code>{s.formula}</code>
          {s.formulaFrom && <span className="muted">{FROM[s.formulaFrom]}</span>}
          {s.why && s.formulaFrom === 'model' && <span className="muted">· {s.why}</span>}
        </div>
      )}
      {(props.focus || blocked) && s.sources.length > 0 && <Sources list={s.sources} />}
      {props.focus && s.context !== s.label && <div className="g-excerpt">原文：{s.context}</div>}
      {s.issues.map((i, k) => (
        <div key={k} className={`g-claim-issue ${i.level}`}>
          {i.text}
        </div>
      ))}
      {editing ? (
        <div className="g-ask">
          <input
            autoFocus
            value={editing.value}
            placeholder={editing.mode === 'formula' ? '比如 sum(Total_Revenue) 或 growth(avg(DAU))' : `按原样式写，比如 ${s.oldText}`}
            onChange={(e) => props.onEdit({ ...editing, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing)
                props.onApply(editing.mode === 'formula' ? { kind: 'formula', slot: s.id, formula: editing.value } : { kind: 'text', slot: s.id, text: editing.value })
              if (e.key === 'Escape') props.onEdit(null)
            }}
          />
          <button
            className="btn small"
            onClick={() =>
              props.onApply(editing.mode === 'formula' ? { kind: 'formula', slot: s.id, formula: editing.value } : { kind: 'text', slot: s.id, text: editing.value })
            }
          >
            确定
          </button>
          <button className="g-link" onClick={() => props.onEdit(null)}>
            取消
          </button>
        </div>
      ) : (
        <div className="deck-acts">
          {s.kind !== 'period' && (
            <button className="g-link" onClick={() => props.onEdit({ id: s.id, mode: 'formula', value: s.formula ?? '' })}>
              改公式
            </button>
          )}
          {s.kind !== 'period' && (
            <button className="g-link" onClick={() => props.onEdit({ id: s.id, mode: 'text', value: s.newText ?? s.oldText })}>
              手填
            </button>
          )}
          <button className="g-link" disabled={props.busy} onClick={() => props.onApply({ kind: 'keep', slot: s.id, keep: !s.kept })}>
            {s.kept ? '用新值' : '退回原值'}
          </button>
        </div>
      )}
    </div>
  )
}

function Sources(props: { list: DeckSource[] }): React.JSX.Element {
  return (
    <div className="deck-sources">
      {props.list.map((x, k) => (
        <div key={k} className="deck-source">
          <span className="g-chip static">{x.file}</span>
          <span>
            {x.column} · {x.period === 'cur' ? '本期' : '上期'}
            {FN[x.fn] ?? x.fn} · {x.from} 至 {x.to} · {x.rows} 行
          </span>
          <b>{fmtNum(x.value)}</b>
        </div>
      ))}
    </div>
  )
}
