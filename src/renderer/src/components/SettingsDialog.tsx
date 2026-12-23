import { useEffect, useState } from 'react'
import { IconChat, IconFolder, IconGlobe, IconMic, IconMonitor, IconSparkle } from './icons'
import type { KnowledgeFolder, DeepSeekEffort, Effort, PermissionStatus, Settings, SettingsUpdate } from '@shared/types'

import { CLAUDE_MODELS as MODELS, EFFORTS as EFFORT_LIST } from './Composer'

const CLAUDE_MODELS = MODELS.map((m) => m.id)
const EFFORTS: Effort[] = EFFORT_LIST.map((e) => e.id)
const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-v4-pro']

type Tab = 'model' | 'personal' | 'voice' | 'knowledge' | 'computer' | 'browser'
/** Left-hand categories, like ChatGPT's and Claude's settings. All tabs share one draft and one Save. */
const TABS: Array<{ id: Tab; label: string; icon: (p: { size?: number }) => React.JSX.Element }> = [
  { id: 'model', label: '模型', icon: IconSparkle },
  { id: 'personal', label: '个性化', icon: IconChat },
  { id: 'voice', label: '语音', icon: IconMic },
  { id: 'knowledge', label: '知识库', icon: IconFolder },
  { id: 'computer', label: '电脑控制', icon: IconMonitor },
  { id: 'browser', label: '浏览器', icon: IconGlobe }
]
const DEEPSEEK_EFFORTS: Array<{ value: DeepSeekEffort; label: string }> = [
  { value: 'none', label: '关闭思考' },
  { value: 'low', label: 'low' },
  { value: 'high', label: 'high（默认）' },
  { value: 'max', label: 'max' }
]

export function SettingsDialog(props: { settings: Settings; onSave: (u: SettingsUpdate) => Promise<void>; onClose: () => void }): React.JSX.Element {
  const s = props.settings
  const [provider, setProvider] = useState(s.provider)
  const [aModel, setAModel] = useState(s.anthropic.model)
  const [aBase, setABase] = useState(s.anthropic.baseURL)
  const [aKey, setAKey] = useState('')
  const [effort, setEffort] = useState<Effort>(s.anthropic.effort)
  const [oModel, setOModel] = useState(s.openai.model)
  const [oBase, setOBase] = useState(s.openai.baseURL)
  const [oKey, setOKey] = useState('')
  const [dModel, setDModel] = useState(s.deepseek.model)
  const [dBase, setDBase] = useState(s.deepseek.baseURL)
  const [dEffort, setDEffort] = useState<DeepSeekEffort>(s.deepseek.effort)
  const [dKey, setDKey] = useState('')
  const [maxEdge, setMaxEdge] = useState(s.screenshotMaxEdge)
  const [maxSteps, setMaxSteps] = useState(s.maxSteps)
  const [cAuto, setCAuto] = useState(s.compaction?.auto ?? true)
  const [cThreshold, setCThreshold] = useState(s.compaction?.threshold ?? 80)
  const [cWindow, setCWindow] = useState(s.compaction?.contextWindow ?? 0)
  const [approval, setApproval] = useState(s.computerApproval)
  const [hideWin, setHideWin] = useState(s.hideWindowDuringComputerUse)
  const [replyStyle, setReplyStyle] = useState(s.imReplyStyle ?? '')
  const [fillOnly, setFillOnly] = useState(s.browserFillOnly ?? false)
  const [perm, setPerm] = useState<PermissionStatus | null>(null)
  const [vOn, setVOn] = useState(s.voice.enabled)
  const [vShortcut, setVShortcut] = useState(s.voice.shortcut)
  const [vEngine, setVEngine] = useState(s.voice.engine)
  const [vBase, setVBase] = useState(s.voice.baseURL)
  const [vModel, setVModel] = useState(s.voice.model)
  const [vLang, setVLang] = useState(s.voice.language)
  const [vMode, setVMode] = useState(s.voice.mode)
  const [vKey, setVKey] = useState('')
  const [saveError, setSaveError] = useState('')
  const [tab, setTab] = useState<Tab>('model')

  useEffect(() => {
    void window.wren.permissions.check().then(setPerm)
  }, [])

  const save = async (): Promise<void> => {
    await props.onSave({
      provider,
      anthropic: { model: aModel.trim(), baseURL: aBase.trim(), effort, ...(aKey ? { apiKey: aKey.trim() } : {}) },
      openai: { model: oModel.trim(), baseURL: oBase.trim(), ...(oKey ? { apiKey: oKey.trim() } : {}) },
      deepseek: { model: dModel.trim(), baseURL: dBase.trim(), effort: dEffort, ...(dKey ? { apiKey: dKey.trim() } : {}) },
      screenshotMaxEdge: maxEdge,
      maxSteps,
      compaction: { auto: cAuto, threshold: cThreshold, contextWindow: cWindow },
      computerApproval: approval,
      hideWindowDuringComputerUse: hideWin,
      browserFillOnly: fillOnly,
      imReplyStyle: replyStyle,
      voice: {
        enabled: vOn,
        shortcut: vShortcut.trim(),
        engine: vEngine,
        baseURL: vBase.trim(),
        model: vModel.trim(),
        language: vLang.trim(),
        mode: vMode,
        ...(vKey ? { apiKey: vKey.trim() } : {})
      }
    }).then(
      () => props.onClose(),
      (err: unknown) => setSaveError(String(err instanceof Error ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    )
  }

  const pickEngine = (e: Settings['voice']['engine']): void => {
    setVEngine(e)
    // Swap in the usual address for the engine unless the user typed their own.
    if (e === 'local' && (!vBase || vBase === 'https://api.openai.com/v1')) setVBase('http://127.0.0.1:8178/v1')
    if (e === 'openai' && (!vBase || vBase.startsWith('http://127.0.0.1') || vBase.includes('deepseek.com'))) setVBase('https://api.openai.com/v1')
    if (e === 'deepseek' && (!vBase || vBase.startsWith('http://127.0.0.1') || vBase.includes('openai.com'))) setVBase('https://api.deepseek.com')
    if (e === 'local' && vBase.includes('deepseek.com')) setVBase('http://127.0.0.1:8178/v1')
    if (e === 'local' && vModel.startsWith('gpt-')) setVModel('whisper-1')
    if (e === 'openai' && vModel === 'whisper-1') setVModel('gpt-4o-mini-transcribe')
  }

  const permRow = (label: string, v: boolean | null | undefined, kind: 'accessibility' | 'screenRecording'): React.JSX.Element => (
    <div className="perm-row">
      <span>{label}</span>
      <span className={v ? 'ok' : 'bad'}>{v === null || v === undefined ? '未知' : v ? '已允许' : '未允许'}</span>
      {!v && perm?.platform === 'darwin' && (
        <button className="btn small" onClick={() => void window.wren.permissions.request(kind).then(setPerm)}>
          去设置
        </button>
      )}
    </div>
  )

  return (
    <div className="modal-back" onMouseDown={props.onClose}>
      <div className="modal settings" onMouseDown={(e) => e.stopPropagation()}>
        <nav className="settings-nav" aria-label="设置分类">
          <h2>设置</h2>
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
              <t.icon size={16} />
              {t.label}
            </button>
          ))}
        </nav>
        <div className="settings-main">
          <h3 className="settings-title">{TABS.find((t) => t.id === tab)?.label}</h3>
          <div className="settings-body">
            {tab === 'model' && (
              <>
              <label>
                模型服务
                <select value={provider} onChange={(e) => setProvider(e.target.value as Settings['provider'])}>
                  <option value="anthropic">Anthropic（Claude）</option>
                  <option value="deepseek">DeepSeek</option>
                  <option value="openai">OpenAI 兼容接口</option>
                </select>
              </label>
              {provider === 'anthropic' ? (
                <fieldset>
                  <label>
                    模型
                    <input list="claude-models" value={aModel} onChange={(e) => setAModel(e.target.value)} />
                    <datalist id="claude-models">
                      {CLAUDE_MODELS.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </label>
                  <label>
                    思考力度（effort）
                    <select value={effort} onChange={(e) => setEffort(e.target.value as Effort)}>
                      {EFFORTS.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    API Key
                    <input
                      type="password"
                      value={aKey}
                      placeholder={s.anthropic.hasKey ? '已保存（留空不变）' : '留空则用 ant auth login 或 ANTHROPIC_API_KEY'}
                      onChange={(e) => setAKey(e.target.value)}
                    />
                  </label>
                  {s.anthropic.hasKey && (
                    <button className="link" onClick={() => void props.onSave({ anthropic: { apiKey: null } })}>
                      清除已保存的 Key
                    </button>
                  )}
                  <label>
                    Base URL（可选）
                    <input value={aBase} placeholder="https://api.anthropic.com" onChange={(e) => setABase(e.target.value)} />
                  </label>
                </fieldset>
              ) : provider === 'deepseek' ? (
                <fieldset>
                  <label>
                    模型
                    <input list="deepseek-models" value={dModel} onChange={(e) => setDModel(e.target.value)} />
                    <datalist id="deepseek-models">
                      {DEEPSEEK_MODELS.map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </label>
                  <p className="muted">deepseek-flash 能看图（截图、元素截图）；deepseek-v4-pro 只收文字，图片会被略过，电脑控制只能靠辅助功能控件树。</p>
                  <label>
                    思考力度（reasoning_effort）
                    <select value={dEffort} onChange={(e) => setDEffort(e.target.value as DeepSeekEffort)}>
                      {DEEPSEEK_EFFORTS.map((x) => (
                        <option key={x.value} value={x.value}>
                          {x.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    API Key
                    <input
                      type="password"
                      value={dKey}
                      placeholder={s.deepseek.hasKey ? '已保存（留空不变）' : '留空则用 DEEPSEEK_API_KEY 环境变量'}
                      onChange={(e) => setDKey(e.target.value)}
                    />
                  </label>
                  {s.deepseek.hasKey && (
                    <button className="link" onClick={() => void props.onSave({ deepseek: { apiKey: null } })}>
                      清除已保存的 Key
                    </button>
                  )}
                  <label>
                    Base URL
                    <input value={dBase} placeholder="https://api.deepseek.com" onChange={(e) => setDBase(e.target.value)} />
                  </label>
                </fieldset>
              ) : (
                <fieldset>
                  <label>
                    模型
                    <input value={oModel} onChange={(e) => setOModel(e.target.value)} />
                  </label>
                  <label>
                    API Key
                    <input type="password" value={oKey} placeholder={s.openai.hasKey ? '已保存（留空不变）' : ''} onChange={(e) => setOKey(e.target.value)} />
                  </label>
                  <label>
                    Base URL
                    <input value={oBase} onChange={(e) => setOBase(e.target.value)} />
                  </label>
                </fieldset>
              )}
                <h4 className="settings-sub">运行</h4>
              <label>
                每条消息最多步数
                <input type="number" min={1} max={300} value={maxSteps} onChange={(e) => setMaxSteps(Number(e.target.value))} />
              </label>
                <h4 className="settings-sub">上下文压缩</h4>
              <label className="check">
                <input type="checkbox" checked={cAuto} onChange={(e) => setCAuto(e.target.checked)} />
                对话接近上下文上限时，自动把早前的消息压缩成摘要再继续（原消息仍可回看）
              </label>
              <label>
                到多少时压缩（上下文窗口的百分比）
                <input type="number" min={50} max={95} value={cThreshold} disabled={!cAuto} onChange={(e) => setCThreshold(Number(e.target.value))} />
              </label>
              <label>
                上下文窗口（tokens，0 = 按模型自动判断）
                <input type="number" min={0} step={1000} value={cWindow} onChange={(e) => setCWindow(Number(e.target.value))} />
              </label>
              </>
            )}
            {tab === 'personal' && (
              <>
              <label>
                我平时怎么回消息（回复建议会照这个写）
                <textarea
                  rows={3}
                  value={replyStyle}
                  placeholder="例如：简短、口语化，不用敬语；跟客户说话礼貌一点；中文聊天用中文回"
                  onChange={(e) => setReplyStyle(e.target.value)}
                />
              </label>
              </>
            )}
            {tab === 'voice' && (
              <>
              <label className="check">
                <input type="checkbox" checked={vOn} onChange={(e) => setVOn(e.target.checked)} />
                按全局快捷键打开语音条，说一句话让 Wren 操作电脑或指给你看
              </label>
              <label>
                快捷键
                <input value={vShortcut} placeholder="Alt+Space" onChange={(e) => setVShortcut(e.target.value)} />
              </label>
              <label>
                默认模式
                <select value={vMode} onChange={(e) => setVMode(e.target.value as Settings['voice']['mode'])}>
                  <option value="drive">执行：Wren 直接操作</option>
                  <option value="guide">指引：只在屏幕上指给你看，不动手</option>
                </select>
              </label>
              <label>
                语音识别
                <select value={vEngine} onChange={(e) => pickEngine(e.target.value as Settings['voice']['engine'])}>
                  <option value="openai">OpenAI 兼容接口（/audio/transcriptions）</option>
                  <option value="deepseek">DeepSeek 语音识别（可直接用 DeepSeek 的 Key）</option>
                  <option value="local">本机 whisper 服务（声音不出这台电脑）</option>
                </select>
              </label>
              <label>
                接口地址
                <input value={vBase} onChange={(e) => setVBase(e.target.value)} />
              </label>
              {vEngine === 'local' && <p className="muted">只接受 127.0.0.1 或 localhost 上的地址，例如 whisper.cpp 的 whisper-server。</p>}
              {vEngine === 'deepseek' && <p className="muted">自动识别语言，不用选模型。单次录音最长 120 秒。</p>}
              {vEngine !== 'deepseek' && (
                <>
                  <label>
                    识别模型
                    <input value={vModel} onChange={(e) => setVModel(e.target.value)} />
                  </label>
                  <label>
                    语言（留空自动识别）
                    <input value={vLang} placeholder="zh" onChange={(e) => setVLang(e.target.value)} />
                  </label>
                </>
              )}
              {vEngine !== 'local' && (
                <>
                  <label>
                    识别用的 API Key
                    <input
                      type="password"
                      value={vKey}
                      placeholder={s.voice.hasKey ? '已保存（留空不变）' : vEngine === 'deepseek' ? '留空则用 DeepSeek 模型的 Key' : ''}
                      onChange={(e) => setVKey(e.target.value)}
                    />
                  </label>
                  {s.voice.hasKey && (
                    <button className="link" onClick={() => void props.onSave({ voice: { apiKey: null } })}>
                      清除已保存的 Key
                    </button>
                  )}
                </>
              )}
              </>
            )}
            {tab === 'knowledge' && <KnowledgeSection />}
            {tab === 'computer' && (
              <>
              <label>
                确认方式
                <select value={approval} onChange={(e) => setApproval(e.target.value as Settings['computerApproval'])}>
                  <option value="session">每次任务开始前问一次</option>
                  <option value="every">每一步都问</option>
                </select>
              </label>
              <label className="check">
                <input type="checkbox" checked={hideWin} onChange={(e) => setHideWin(e.target.checked)} />
                操作期间把 Wren 主窗口最小化
              </label>
              <label>
                截图最长边（像素）
                <input type="number" min={640} max={2576} value={maxEdge} onChange={(e) => setMaxEdge(Number(e.target.value))} />
              </label>
              <h4 className="settings-sub">系统权限</h4>
              <div className="perms">
                {perm?.platform !== 'darwin' ? (
                  <p className="muted">电脑控制只在 macOS 上可用。</p>
                ) : !perm.helperFound ? (
                  <p className="muted">没找到 macctl 助手，先运行 npm run helper:build。</p>
                ) : (
                  <>
                    {permRow('辅助功能', perm.accessibility, 'accessibility')}
                    {permRow('屏幕录制', perm.screenRecording, 'screenRecording')}
                    <p className="muted">授权后需要重启 Wren。开发时权限要给运行 npm run dev 的终端或编辑器。</p>
                  </>
                )}
              </div>
              </>
            )}
            {tab === 'browser' && (
              <>
              <label className="check">
                <input type="checkbox" checked={fillOnly} onChange={(e) => setFillOnly(e.target.checked)} />
                只填模式：AI 只填表单，不点提交、保存、发送，也不按回车；填过的字段会描黄框，由我检查后自己提交
              </label>
              </>
            )}
          </div>
          <div className="settings-footer">
            {saveError && <p className="error-text">{saveError}</p>}
            <div className="modal-actions">
              <button className="btn" onClick={props.onClose}>
                取消
              </button>
              <button className="btn primary" onClick={() => void save()}>
                保存
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Folders the user lets Wren read for 有据回复. Changes apply at once, not on save. */
function KnowledgeSection(): React.JSX.Element {
  const [folders, setFolders] = useState<KnowledgeFolder[]>([])
  const [err, setErr] = useState('')
  useEffect(() => {
    void window.wren.knowledge.list().then(setFolders)
    return window.wren.knowledge.onChanged(setFolders)
  }, [])
  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setErr('')
    try {
      await fn()
    } catch (e) {
      setErr(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }
  return (
    <div className="knowledge">
      <div className="hint">有据回复只读这里列出的文件夹：Markdown、文本、CSV、JSON、HTML 和 Word（.docx）。PDF 暂时读不了。文件只在本机读取，起草时只把找到的几段发给模型。</div>
      {folders.map((f) => (
        <div key={f.id} className="kf">
          <label className="check-row">
            <input type="checkbox" checked={f.enabled} onChange={(e) => void run(() => window.wren.knowledge.setEnabled(f.id, e.target.checked))} />
            <b>{f.name}</b>
          </label>
          <span className="kf-path" title={f.path}>{f.path}</span>
          <span className="kf-stats">
            {f.stats
              ? f.stats.error
                ? `读取出错：${f.stats.error}`
                : `${f.stats.files} 个文件，${f.stats.passages} 段${f.stats.skipped ? `，跳过 ${f.stats.skipped} 个` : ''}`
              : '正在读取…'}
          </span>
          <button type="button" className="btn small" onClick={() => void run(() => window.wren.knowledge.refresh(f.id))}>
            重新读取
          </button>
          <button type="button" className="btn small danger" onClick={() => void run(() => window.wren.knowledge.remove(f.id))}>
            移除
          </button>
        </div>
      ))}
      <button type="button" className="btn small" onClick={() => void run(() => window.wren.knowledge.add())}>
        添加文件夹…
      </button>
      {err && <div className="error-text">{err}</div>}
    </div>
  )
}
