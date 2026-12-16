import { useEffect, useRef, useState } from 'react'
import type { GateIssue, GroundedDraft, GroundedMetricsSummary, GroundedRequest, GroundedSource, TargetCheck } from '@shared/types'
import { IconCheck, IconInsert, IconLink, IconX } from './icons'

const cleanErr = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

/**
 * 有据回复: draft a reply where every statement names its source, show the evidence beside it,
 * and insert into the chat only after checking it's still the same chat. Never sends.
 */
export function GroundedPanel(props: { tabId: string; chatTitle: string; hasMessages: boolean }): React.JSX.Element {
  const { tabId } = props
  const [draft, setDraft] = useState<GroundedDraft | null>(null)
  const [text, setText] = useState('')
  const [gate, setGate] = useState<GroundedDraft['gate'] | null>(null)
  const [instruction, setInstruction] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [check, setCheck] = useState<TargetCheck | null>(null)
  const [note, setNote] = useState('')
  const [focus, setFocus] = useState<string | null>(null)
  const [rejecting, setRejecting] = useState<{ i: number; note: string } | null>(null)
  const [rejected, setRejected] = useState<{ claim: string; note: string }[]>([])
  const [metrics, setMetrics] = useState<GroundedMetricsSummary | null>(null)
  /** The user saw the messages that came in after the draft and chose to insert anyway. */
  const [acceptedNew, setAcceptedNew] = useState(false)
  const cards = useRef(new Map<string, HTMLDivElement>())
  const edited = !!draft && text.trim() !== draft.draft.trim()

  useEffect(() => {
    void window.wren.grounded.metrics().then(setMetrics)
  }, [])

  // Re-run the rules when the user edits the draft by hand.
  useEffect(() => {
    if (!draft) return
    if (!edited) {
      setGate(draft.gate)
      return
    }
    const t = setTimeout(() => void window.wren.grounded.recheck(draft.id, text).then(setGate).catch(() => {}), 350)
    return () => clearTimeout(t)
  }, [text, draft?.id])

  const generate = async (extra: Partial<GroundedRequest> = {}): Promise<void> => {
    setBusy(true)
    setErr('')
    setCheck(null)
    setNote('')
    try {
      const d = await window.wren.grounded.generate({
        tabId,
        instruction,
        fromDraftId: draft && draft.target.chatTitle === props.chatTitle ? draft.id : undefined,
        rejected,
        ...extra
      })
      setDraft(d)
      setAcceptedNew(false)
      setText(d.draft)
      setGate(d.gate)
      setRejected([])
      setRejecting(null)
      setFocus(null)
    } catch (e) {
      const m = cleanErr(e)
      if (!/abort/i.test(m)) setErr(m)
    } finally {
      setBusy(false)
    }
  }

  const insert = async (opts: { mode?: 'replace' | 'append'; allowNewMessages?: boolean } = {}): Promise<void> => {
    if (!draft) return
    setErr('')
    setNote('')
    try {
      const allow = opts.allowNewMessages || acceptedNew
      if (opts.allowNewMessages) setAcceptedNew(true)
      const r = await window.wren.grounded.insert(draft.id, text, { mode: opts.mode, allowNewMessages: allow })
      if (r.ok) {
        setCheck(null)
        setNote('已放进输入框，没有发送。检查无误后由你按发送。')
        void window.wren.grounded.metrics().then(setMetrics)
      } else setCheck(r.check)
    } catch (e) {
      setErr(cleanErr(e))
    }
  }

  const removeSource = (id: string): void => void generate({ removedSources: [id] })
  const openSource = async (s: GroundedSource): Promise<void> => {
    if (!draft) return
    const ok = await window.wren.grounded.openSource(draft.id, s.id)
    if (!ok) setErr(s.kind === 'chat' ? '在聊天页面里没找到这条消息，可能已经滚出去了。' : '打不开这个文件，它可能被移动了。')
  }
  const showSource = (id: string): void => {
    setFocus(id)
    cards.current.get(id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  const blocks = gate?.issues.filter((x) => x.level === 'block') ?? []
  const warns = gate?.issues.filter((x) => x.level === 'warn') ?? []
  const switched = !!draft && !!props.chatTitle && !!draft.target.chatTitle && draft.target.chatTitle !== props.chatTitle
  const needsFollowUp = blocks.some((x) => x.rule === 'authority' || x.rule === 'figure' || x.rule === 'conflict')
  const chatCount = draft?.sources.filter((s) => s.kind === 'chat').length ?? 0
  const fileCount = draft?.sources.filter((s) => s.kind === 'file').length ?? 0

  return (
    <div className="grounded">
      <div className="g-ask">
        <input
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder="想让这条回复做什么（可选），比如：答复退款能不能办"
          onKeyDown={(e) => e.key === 'Enter' && !busy && props.hasMessages && void generate()}
        />
        {busy ? (
          <button className="btn small" onClick={() => void window.wren.grounded.cancel(tabId)}>
            停止
          </button>
        ) : (
          <button className="btn small primary" disabled={!props.hasMessages} onClick={() => void generate()}>
            {draft ? '重新生成' : '生成草稿'}
          </button>
        )}
      </div>
      {busy && <div className="assist-note">正在读会话和知识源，起草中…</div>}
      {err && <div className="assist-note bad">{err}</div>}

      {draft && (
        <>
          <div className="g-read">
            读了：{draft.target.app} · {draft.target.chatTitle || '当前聊天'} 的 {chatCount} 条消息；
            {draft.folders.length ? ` 知识源 ${draft.folders.join('、')}，找到 ${fileCount} 段相关内容` : ' 没有知识源（在 设置 › 知识源 里添加文件夹）'}
            <span className="g-ms"> · 用时 {(draft.ms / 1000).toFixed(1)} 秒</span>
          </div>

          {switched && (
            <div className="g-banner bad">
              会话已经切到「{props.chatTitle}」，这份草稿是写给「{draft.target.chatTitle}」的，不能插到这里。
              <button className="btn small" onClick={() => void generate({ fromDraftId: undefined })}>
                为当前会话重新生成
              </button>
            </div>
          )}

          <GateBanner ok={!!gate?.ok} blocks={blocks} warns={warns} edited={edited} />
          {needsFollowUp && !draft.followUpOnly && (
            <button className="btn small g-follow" disabled={busy} onClick={() => void generate({ followUpOnly: true })}>
              改成先追问缺的信息
            </button>
          )}

          <textarea className="g-draft" value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(8, Math.max(3, text.split('\n').length + 1))} />

          {!!draft.claims.length && (
            <div className="g-section">
              <div className="g-h">每句的依据</div>
              {draft.claims.map((c, i) => (
                <div key={i} className={`g-claim ${c.status}`}>
                  <span className="g-dot" title={c.status === 'ok' ? '有依据' : c.issues.join('；')} />
                  <div className="g-claim-body">
                    <span>{c.text}</span>
                    {!!c.issues.length && <span className="g-claim-issue">{c.issues.join('；')}</span>}
                    {rejecting?.i === i && (
                      <div className="g-reject">
                        <input
                          autoFocus
                          value={rejecting.note}
                          placeholder="哪里不对？比如：价格已经调了"
                          onChange={(e) => setRejecting({ i, note: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              setRejected((r) => [...r, { claim: c.text, note: rejecting.note }])
                              setRejecting(null)
                            }
                            if (e.key === 'Escape') setRejecting(null)
                          }}
                        />
                        <button
                          className="btn small"
                          onClick={() => {
                            setRejected((r) => [...r, { claim: c.text, note: rejecting.note }])
                            setRejecting(null)
                          }}
                        >
                          退回
                        </button>
                      </div>
                    )}
                  </div>
                  <span className="g-chips">
                    {c.sources.map((id) => (
                      <button key={id} className={`g-chip ${draft.removedSources.includes(id) ? 'gone' : ''} ${focus === id ? 'on' : ''}`} onClick={() => showSource(id)}>
                        {id}
                      </button>
                    ))}
                    {rejected.some((r) => r.claim === c.text) ? (
                      <span className="g-rejected">已退回</span>
                    ) : (
                      <button className="g-link" onClick={() => setRejecting({ i, note: '' })}>
                        退回
                      </button>
                    )}
                  </span>
                </div>
              ))}
              {!!rejected.length && (
                <button className="btn small" disabled={busy} onClick={() => void generate()}>
                  按退回意见重写（{rejected.length} 条）
                </button>
              )}
            </div>
          )}

          {!!draft.missing.length && (
            <div className="g-section">
              <div className="g-h">缺的信息</div>
              {draft.missing.map((m, i) => (
                <div key={i} className="g-missing">
                  <b>{m.what}</b>
                  {m.ask && <span>可以问：{m.ask}</span>}
                </div>
              ))}
            </div>
          )}

          {!!draft.conflicts.length && (
            <div className="g-section">
              <div className="g-h">来源冲突</div>
              {draft.conflicts.map((c, i) => (
                <div key={i} className="g-conflict">
                  <b>{c.topic}</b>
                  <span className="g-chips">
                    {c.sources.map((id) => (
                      <button key={id} className="g-chip" onClick={() => showSource(id)}>
                        {id}
                      </button>
                    ))}
                  </span>
                  {c.note && <span>{c.note}</span>}
                </div>
              ))}
            </div>
          )}

          <div className="g-section">
            <div className="g-h">来源</div>
            {draft.sources
              .filter((s) => s.kind === 'file' || draft.claims.some((c) => c.sources.includes(s.id)) || draft.conflicts.some((c) => c.sources.includes(s.id)))
              .map((s) => {
                const gone = draft.removedSources.includes(s.id)
                return (
                  <div
                    key={s.id}
                    ref={(el) => {
                      if (el) cards.current.set(s.id, el)
                    }}
                    className={`g-card ${focus === s.id ? 'on' : ''} ${gone ? 'gone' : ''}`}
                  >
                    <div className="g-card-head">
                      <span className="g-chip static">{s.id}</span>
                      <span className="g-card-label">{s.kind === 'file' ? `${s.folderName} / ${s.label}` : `聊天 · ${s.label}`}</span>
                      {s.kind === 'file' && <span className="g-lines">第 {s.lineStart}-{s.lineEnd} 行</span>}
                      <span className="spacer" />
                      <button className="icon" title={s.kind === 'file' ? '打开文件' : '在聊天里定位这条消息'} onClick={() => void openSource(s)}>
                        <IconLink size={14} />
                      </button>
                      {!gone && (
                        <button className="icon" title="摘除这个来源，按剩下的重新起草" disabled={busy} onClick={() => removeSource(s.id)}>
                          <IconX size={14} />
                        </button>
                      )}
                    </div>
                    <div className="g-excerpt">{gone ? '已摘除，草稿不再用它。' : s.excerpt}</div>
                  </div>
                )
              })}
          </div>

          <CheckBox check={check} onChoose={(c) => {
            if (c === 'cancel') {
              setCheck(null)
              setNote('好，没动输入框。你改完后可以再点插入，我会重新检查一遍。')
            } else if (c === 'regenerate') void generate({ fromDraftId: undefined })
            else if (c === 'insert-anyway') void insert({ allowNewMessages: true })
            else void insert({ mode: c })
          }} />
          {note && <div className="assist-note good">{note}</div>}

          <div className="g-foot">
            <button className="btn primary" disabled={!gate?.ok || switched || busy || !text.trim()} onClick={() => void insert()} title="放进聊天输入框，不会发送">
              <IconInsert size={14} /> 插入输入框（不发送）
            </button>
          </div>
        </>
      )}

      {metrics && metrics.drafts > 0 && (
        <div className="g-metrics">
          最近 {metrics.drafts} 份草稿
          {metrics.medianMsToSendable !== null && ` · 拿到能发的草稿中位 ${(metrics.medianMsToSendable / 1000).toFixed(1)} 秒`}
          {metrics.compared > 0 && ` · 发出前改了事实 ${metrics.factEdits}/${metrics.compared}`}
          {metrics.avgEditRatio !== null && ` · 平均改动 ${Math.round(metrics.avgEditRatio * 100)}%`}
        </div>
      )}
    </div>
  )
}

function GateBanner(props: { ok: boolean; blocks: GateIssue[]; warns: GateIssue[]; edited: boolean }): React.JSX.Element {
  return (
    <div className={`g-gate ${props.ok ? 'ok' : 'bad'}`}>
      <div className="g-gate-head">
        {props.ok ? <IconCheck size={14} /> : <IconX size={14} />}
        {props.ok ? '通过检查，可以插入' : '没过检查，不能插入'}
        {props.edited && <span className="g-ms">（按你改过的文字重新查过）</span>}
      </div>
      {[...props.blocks, ...props.warns].map((x, i) => (
        <div key={i} className={`g-issue ${x.level}`}>
          {x.text}
        </div>
      ))}
    </div>
  )
}

type Choice = 'replace' | 'append' | 'cancel' | 'regenerate' | 'insert-anyway'

function CheckBox(props: { check: TargetCheck | null; onChoose: (c: Choice) => void }): React.JSX.Element | null {
  const c = props.check
  if (!c || c.status === 'ok') return null
  return (
    <div className={`g-banner ${c.status === 'taken-over' || c.status === 'new-messages' ? 'warn' : 'bad'}`}>
      <div>{c.text}</div>
      {c.status === 'new-messages' && (
        <div className="g-new">
          {c.newMessages.slice(-3).map((m, i) => (
            <div key={i}>
              {m.direction === 'out' ? '我' : m.sender || '对方'}：{m.text.slice(0, 80)}
            </div>
          ))}
        </div>
      )}
      {c.status === 'taken-over' && <div className="g-new">输入框里现在是：{c.inputText.slice(0, 120)}</div>}
      <div className="g-actions">
        {c.status === 'taken-over' && (
          <>
            <button className="btn small" onClick={() => props.onChoose('replace')}>
              替换
            </button>
            <button className="btn small" onClick={() => props.onChoose('append')}>
              接在后面
            </button>
            <button className="btn small" onClick={() => props.onChoose('cancel')}>
              先不插入
            </button>
          </>
        )}
        {c.status === 'new-messages' && (
          <>
            <button className="btn small primary" onClick={() => props.onChoose('regenerate')}>
              按新消息重新生成
            </button>
            <button className="btn small" onClick={() => props.onChoose('insert-anyway')}>
              仍然插入
            </button>
            <button className="btn small" onClick={() => props.onChoose('cancel')}>
              先不插入
            </button>
          </>
        )}
        {(c.status === 'switched' || c.status === 'gone') && (
          <button className="btn small" onClick={() => props.onChoose('regenerate')}>
            为当前会话重新生成
          </button>
        )}
      </div>
    </div>
  )
}
