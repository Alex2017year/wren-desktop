import { useCallback, useEffect, useRef, useState } from 'react'
import type { SopDraft, SopDraftEdit, SopEntry, SopItem, SopLibraryInfo, SopRecordItem, SopSection } from '@shared/types'
import { IconCheck, IconFolder, IconPlus, IconSparkle, IconTrash, IconX } from './icons'

const cleanErr = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const SECTIONS: { key: SopSection; name: string; hint: string }[] = [
  { key: 'inputs', name: '输入', hint: '开始前要准备好的东西' },
  { key: 'steps', name: '步骤', hint: '按顺序做' },
  { key: 'checks', name: '检查', hint: '交付前核对' },
  { key: 'pitfalls', name: '坑', hint: '上次踩过或改过的地方' }
]

const KIND: Record<SopRecordItem['kind'], string> = { user: '你说的', assistant: 'Wren 的回答', tool: '工具步骤', deck: 'PPT 更新', draft: '有据回复', edit: '你的修改' }

function toEdit(d: SopDraft): SopDraftEdit {
  return { title: d.title, goal: d.goal, triggers: d.triggers, inputs: d.inputs, steps: d.steps, checks: d.checks, pitfalls: d.pitfalls, deck: d.deck }
}

function readLine(d: SopDraft): string {
  const n = (k: SopRecordItem['kind']): number => d.record.filter((r) => r.kind === k).length
  const parts = [`对话 ${n('user') + n('assistant')} 条`]
  if (n('tool')) parts.push(`工具步骤 ${n('tool')} 次`)
  if (n('deck')) parts.push(`PPT 更新 ${n('deck')} 条`)
  if (n('draft')) parts.push(`有据回复 ${n('draft')} 次`)
  if (n('edit')) parts.push(`你的修改 ${n('edit')} 处`)
  return `只读了「${d.convTitle || '这段对话'}」的 ${d.record.length} 条记录（${parts.join('、')}），没读别的。`
}

/**
 * 总结成 SOP: turn the current conversation into a SOP where every item cites the record, let the
 * user fix or drop items, and save Markdown only when they press save. Below it, the saved SOPs.
 */
export function SopPanel(props: {
  conv: { id: string; title: string } | null
  /** Bumped to start a summary of `conv` from outside (chat header, PPT page). */
  request: number
  onUse: (entry: SopEntry, text: string) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState<SopDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [hint, setHint] = useState('')
  const [lib, setLib] = useState<SopLibraryInfo | null>(null)
  const [saved, setSaved] = useState<SopEntry | null>(null)
  const [editing, setEditing] = useState<{ section: SopSection; id: string; text: string } | null>(null)
  const [openRef, setOpenRef] = useState<string | null>(null)
  const [confirmDel, setConfirmDel] = useState<string | null>(null)
  const [triggersText, setTriggersText] = useState('')
  const seen = useRef(0)

  const loadLib = useCallback(async () => setLib(await window.wren.sop.library()), [])
  useEffect(() => void loadLib(), [loadLib])

  const summarize = useCallback(async () => {
    if (!props.conv) return
    setBusy(true)
    setErr('')
    setSaved(null)
    setEditing(null)
    try {
      const d = await window.wren.sop.summarize(props.conv.id, hint)
      setDraft(d)
      setTriggersText(d.triggers.join('、'))
    } catch (e) {
      const m = cleanErr(e)
      if (!/abort/i.test(m)) setErr(m)
    } finally {
      setBusy(false)
    }
  }, [props.conv, hint])

  useEffect(() => {
    if (props.request > seen.current) {
      seen.current = props.request
      void summarize()
    }
  }, [props.request, summarize])

  const apply = async (edit: SopDraftEdit): Promise<void> => {
    if (!draft) return
    setDraft({ ...draft, ...edit })
    try {
      setDraft(await window.wren.sop.recheck(draft.id, edit))
    } catch (e) {
      setErr(cleanErr(e))
    }
  }

  const setItems = (section: SopSection, items: SopItem[]): Promise<void> => apply({ ...toEdit(draft!), [section]: items })

  const save = async (): Promise<void> => {
    if (!draft) return
    setBusy(true)
    setErr('')
    try {
      const e = await window.wren.sop.save(draft.id, toEdit(draft))
      setSaved(e)
      setDraft(null)
      await loadLib()
    } catch (x) {
      setErr(cleanErr(x))
    } finally {
      setBusy(false)
    }
  }

  const use = async (e: SopEntry): Promise<void> => {
    const text = await window.wren.sop.read(e.id)
    if (text) props.onUse(e, text)
  }

  const record = new Map((draft?.record ?? []).map((r) => [r.id, r]))

  return (
    <div className="deck sop">
      <div className="deck-inner">
        <div className="deck-title">
          <IconSparkle size={18} />
          <span>总结成 SOP</span>
        </div>
        <div className="deck-sub">把做完的一件事总结成下次照着做的步骤。只读这段对话的记录，每条都标出处，你确认后才保存到本机。</div>

        <div className="deck-inputs">
          {props.conv ? (
            <>
              <div className="deck-row">
                <span className="deck-k">对话</span>
                <b className="sop-conv">{props.conv.title || '未命名对话'}</b>
              </div>
              <div className="deck-row">
                <input className="deck-input sop-hint" value={hint} onChange={(e) => setHint(e.target.value)} placeholder="对这份 SOP 的要求（可不填），比如：写给新同事看" />
                {busy && !draft ? (
                  <button className="btn small" onClick={() => void window.wren.sop.cancel()}>
                    停止
                  </button>
                ) : (
                  <button className="btn small primary" disabled={busy} onClick={() => void summarize()}>
                    {draft ? '重新总结' : '总结成 SOP'}
                  </button>
                )}
                {busy && !draft && <span className="muted">正在读这段对话的记录…</span>}
              </div>
            </>
          ) : (
            <div className="muted">先在左边打开一段做完的对话。</div>
          )}
        </div>

        {err && <div className="g-banner bad">{err}</div>}

        {saved && (
          <div className="g-banner ok">
            <span>
              已存为 <b>{saved.name}</b>。下次说到类似的事，输入框上会出现「按 SOP 做」。
            </span>
            <div className="deck-row">
              <button className="btn small" onClick={() => void window.wren.sop.open(saved.id)}>
                打开文件
              </button>
              <button className="btn small" onClick={() => void use(saved)}>
                按 SOP 做
              </button>
            </div>
          </div>
        )}

        {draft && (
          <>
            <div className="g-read">
              {readLine(draft)}
              <span className="g-ms"> · 用时 {(draft.ms / 1000).toFixed(1)} 秒</span>
            </div>

            <div className="g-section">
              <div className="g-h">标题</div>
              <input className="deck-input sop-wide" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} onBlur={() => void apply(toEdit(draft))} />
              <div className="g-h">目标</div>
              <textarea className="g-draft" rows={2} value={draft.goal} onChange={(e) => setDraft({ ...draft, goal: e.target.value })} onBlur={() => void apply(toEdit(draft))} />
              <div className="g-h">什么时候用（说到这些词时提示）</div>
              <input
                className="deck-input sop-wide"
                value={triggersText}
                onChange={(e) => setTriggersText(e.target.value)}
                onBlur={() => void apply({ ...toEdit(draft), triggers: triggersText.split(/[、,，;；\n]/).map((t) => t.trim()).filter(Boolean) })}
                placeholder="用顿号分隔"
              />
            </div>

            {SECTIONS.map(({ key, name, hint: h }) => (
              <div key={key} className="g-section">
                <div className="g-h">
                  {name} <span className="sop-h-hint">{h}</span>
                </div>
                {draft[key].length === 0 && <div className="muted sop-empty">没有</div>}
                {draft[key].map((it, i) => {
                  const isEditing = editing?.section === key && editing.id === it.id
                  return (
                    <div key={it.id} id={`sop-item-${it.id}`} className={`g-card sop-item ${it.status}`}>
                      <div className={`g-claim ${it.status}`}>
                        <span className="g-dot" />
                        <div className="g-claim-body">
                          {isEditing ? (
                            <>
                              <textarea className="g-draft" rows={2} autoFocus value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
                              <div className="deck-acts">
                                <button
                                  className="btn small primary"
                                  onClick={() => {
                                    const items = draft[key].map((x) => (x.id === it.id ? { ...x, text: editing.text, mine: x.mine || editing.text.trim() !== x.text.trim() } : x))
                                    setEditing(null)
                                    void setItems(key, items)
                                  }}
                                >
                                  好
                                </button>
                                <button
                                  className="g-link"
                                  onClick={() => {
                                    setEditing(null)
                                    if (!it.text) setDraft({ ...draft, [key]: draft[key].filter((x) => x.id !== it.id) })
                                  }}
                                >
                                  取消
                                </button>
                              </div>
                            </>
                          ) : (
                            <span>
                              {key === 'steps' ? `${i + 1}. ` : ''}
                              {it.text}
                            </span>
                          )}
                          {!isEditing && (
                            <div className="sop-meta">
                              {it.mine ? (
                                <span className="sop-mine">你写的</span>
                              ) : (
                                <span className="g-chips">
                                  {it.refs.map((r) => (
                                    <button key={r} className={`g-chip ${openRef === `${it.id}:${r}` ? 'on' : ''} ${record.has(r) ? '' : 'gone'}`} onClick={() => setOpenRef(openRef === `${it.id}:${r}` ? null : `${it.id}:${r}`)}>
                                      {r}
                                    </button>
                                  ))}
                                </span>
                              )}
                              <span className="spacer" />
                              <button className="g-link" onClick={() => setEditing({ section: key, id: it.id, text: it.text })}>
                                改
                              </button>
                              <button className="g-link" onClick={() => void setItems(key, draft[key].filter((x) => x.id !== it.id))}>
                                去掉
                              </button>
                            </div>
                          )}
                          {!!it.issues.length && <span className="g-claim-issue">{it.issues.join('；')}。改写或去掉这一条</span>}
                          {it.refs.map((r) => {
                            if (openRef !== `${it.id}:${r}`) return null
                            const rec = record.get(r)
                            if (!rec) return null
                            return (
                              <div key={r} className="g-card on sop-ref">
                                <div className="g-card-head">
                                  <span className="g-chip static">{r}</span>
                                  <span className="g-card-label">{rec.label}</span>
                                  <span className="g-lines">{KIND[rec.kind]}</span>
                                </div>
                                <div className="g-excerpt">{rec.text}</div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    </div>
                  )
                })}
                <button
                  className="g-link sop-add"
                  onClick={() => {
                    const id = `${key}-mine-${Date.now()}`
                    setDraft({ ...draft, [key]: [...draft[key], { id, text: '', refs: [], status: 'ok', issues: [], mine: true }] })
                    setEditing({ section: key, id, text: '' })
                  }}
                >
                  <IconPlus size={11} /> 加一条
                </button>
              </div>
            ))}

            {draft.deck.length > 0 && (
              <div className="g-section">
                <div className="g-h">
                  PPT 公式 <span className="sop-h-hint">下次更新同一页时先用这些</span>
                </div>
                {draft.deck.map((r) => (
                  <div key={r.slideTitle} className="g-card">
                    <div className="g-card-head">
                      <span className="g-card-label">
                        {r.pptxName} ·「{r.slideTitle}」
                      </span>
                    </div>
                    {r.formulas.map((f) => (
                      <div key={f.label} className="deck-formula sop-formula">
                        <span>{f.label}</span>
                        <code>{f.formula}</code>
                        <button
                          className="g-link"
                          title="不记这个公式"
                          onClick={() => void apply({ ...toEdit(draft), deck: draft.deck.map((x) => (x === r ? { ...x, formulas: x.formulas.filter((y) => y !== f) } : x)) })}
                        >
                          <IconX size={11} />
                        </button>
                      </div>
                    ))}
                    {r.kept.length > 0 && <div className="deck-same sop-formula">保留原值：{r.kept.join('、')}</div>}
                  </div>
                ))}
              </div>
            )}

            <div className={`g-gate ${draft.gate.ok ? 'ok' : 'bad'}`}>
              <div className="g-gate-head">
                {draft.gate.ok ? <IconCheck size={14} /> : <IconX size={14} />}
                {draft.gate.ok ? '每一条都对得上记录，或是你自己写的' : `还有 ${draft.gate.issues.length} 处要处理`}
              </div>
              {draft.gate.issues.map((t, k) => (
                <div key={k} className="g-issue block">
                  {t}
                </div>
              ))}
            </div>

            <div className="deck-row deck-save">
              <button className="btn small primary" disabled={busy || !draft.gate.ok} onClick={() => void save()}>
                存成 SOP
              </button>
              <button className="btn small" disabled={busy} onClick={() => (setDraft(null), setEditing(null))}>
                不存了
              </button>
              <span className="muted">{lib ? `存到 ${lib.dir}` : ''}</span>
            </div>
          </>
        )}

        <div className="g-section sop-lib">
          <div className="g-h">我的 SOP</div>
          {lib && (
            <div className="deck-row sop-dir">
              <span className="muted" title={lib.dir}>
                {lib.dir}
              </span>
              <button className="g-link" onClick={() => void window.wren.sop.open()}>
                <IconFolder size={11} /> 打开文件夹
              </button>
              <button className="g-link" onClick={async () => setLib(await window.wren.sop.pickDir())}>
                换文件夹
              </button>
              {lib.inKnowledge ? (
                <span className="sop-mine">已是知识源</span>
              ) : (
                <button className="g-link" title="有据回复也能引用这些 SOP" onClick={async () => setLib(await window.wren.sop.addToKnowledge())}>
                  加为知识源
                </button>
              )}
            </div>
          )}
          {lib && lib.entries.length === 0 && <div className="muted sop-empty">还没有 SOP。做完一件事后点「总结成 SOP」。</div>}
          {lib?.entries.map((e) => (
            <div key={e.id} className="g-card sop-entry">
              <div className="g-card-head">
                <span className="g-card-label">{e.title}</span>
                <span className="g-lines">
                  {e.steps} 步{e.deck.length ? ` · PPT 公式 ${e.deck.reduce((n, r) => n + r.formulas.length, 0)} 个` : ''}
                </span>
              </div>
              {e.goal && <div className="g-excerpt">{e.goal}</div>}
              {e.triggers.length > 0 && <div className="deck-same">说到：{e.triggers.join('、')}</div>}
              <div className="deck-acts">
                <button className="btn small" onClick={() => void use(e)}>
                  按 SOP 做
                </button>
                <button className="g-link" onClick={() => void window.wren.sop.open(e.id)}>
                  打开
                </button>
                {confirmDel === e.id ? (
                  <button
                    className="g-link sop-del"
                    onClick={async () => {
                      setConfirmDel(null)
                      setLib(await window.wren.sop.remove(e.id))
                    }}
                  >
                    确认删除文件
                  </button>
                ) : (
                  <button className="g-link" title="删除这个 SOP 文件" onClick={() => setConfirmDel(e.id)}>
                    <IconTrash size={11} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
