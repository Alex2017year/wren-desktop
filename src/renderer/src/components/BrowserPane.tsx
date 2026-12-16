import { useEffect, useRef, useState } from 'react'
import type { WebviewTag } from 'electron'
import type { Attachment } from '@shared/types'

const HOME = 'https://www.google.com'

/**
 * Right sidebar: a real browser the user and the agent share. The agent drives it through the main
 * process (browser_* tools); the user can pick elements or attach the whole page to the chat.
 */
export function BrowserPane(props: { onAttach: (a: Attachment) => void; onClose: () => void }): React.JSX.Element {
  const ref = useRef<WebviewTag | null>(null)
  const [url, setUrl] = useState(HOME)
  const [input, setInput] = useState(HOME)
  const [loading, setLoading] = useState(false)
  const [picking, setPicking] = useState(false)
  const [canBack, setCanBack] = useState(false)
  const [canFwd, setCanFwd] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const wv = ref.current
    if (!wv) return
    let attached = false
    const sync = (): void => {
      try {
        setUrl(wv.getURL())
        setInput(wv.getURL())
        setCanBack(wv.canGoBack())
        setCanFwd(wv.canGoForward())
      } catch {
        /* not ready */
      }
    }
    const onReady = (): void => {
      if (!attached) {
        attached = true
        void window.wren.browser.attach(wv.getWebContentsId())
      }
      sync()
    }
    const onStart = (): void => {
      setLoading(true)
      setError('')
    }
    const onStop = (): void => {
      setLoading(false)
      sync()
    }
    const onFail = (e: Event): void => {
      const ev = e as unknown as { errorCode: number; errorDescription: string; isMainFrame: boolean }
      if (ev.isMainFrame && ev.errorCode !== -3) setError(`打不开这个页面：${ev.errorDescription}`)
    }
    wv.addEventListener('dom-ready', onReady)
    wv.addEventListener('did-start-loading', onStart)
    wv.addEventListener('did-stop-loading', onStop)
    wv.addEventListener('did-navigate', sync)
    wv.addEventListener('did-navigate-in-page', sync)
    wv.addEventListener('did-fail-load', onFail)
    return () => {
      wv.removeEventListener('dom-ready', onReady)
      wv.removeEventListener('did-start-loading', onStart)
      wv.removeEventListener('did-stop-loading', onStop)
      wv.removeEventListener('did-navigate', sync)
      wv.removeEventListener('did-navigate-in-page', sync)
      wv.removeEventListener('did-fail-load', onFail)
    }
  }, [])

  const go = (): void => {
    const v = input.trim()
    if (!v) return
    const target = /^[a-z][a-z0-9+.-]*:\/\//i.test(v)
      ? v
      : /^[^\s]+\.[^\s]+$/.test(v)
        ? `https://${v}`
        : `https://www.google.com/search?q=${encodeURIComponent(v)}`
    void ref.current?.loadURL(target)
  }

  const pick = async (): Promise<void> => {
    if (picking) {
      await window.wren.browser.cancelPick()
      setPicking(false)
      return
    }
    setPicking(true)
    try {
      const a = await window.wren.browser.pick()
      if (a) props.onAttach(a)
    } catch (e) {
      setError(String((e as Error).message))
    } finally {
      setPicking(false)
    }
  }

  const attachPage = async (): Promise<void> => {
    try {
      props.onAttach(await window.wren.browser.pageAttachment())
    } catch (e) {
      setError(String((e as Error).message))
    }
  }

  return (
    <aside className="browser">
      <div className="browser-bar">
        <button className="icon" disabled={!canBack} onClick={() => ref.current?.goBack()} title="后退">‹</button>
        <button className="icon" disabled={!canFwd} onClick={() => ref.current?.goForward()} title="前进">›</button>
        <button className="icon" onClick={() => (loading ? ref.current?.stop() : ref.current?.reload())} title={loading ? '停止' : '刷新'}>
          {loading ? '×' : '↻'}
        </button>
        <input
          className="url"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) go()
            if (e.key === 'Escape') setInput(url)
          }}
          spellCheck={false}
        />
        <button className="icon" onClick={props.onClose} title="收起（⌘\）">⇥</button>
      </div>
      <div className="browser-actions">
        <button className={`btn small ${picking ? 'active' : ''}`} onClick={() => void pick()}>
          {picking ? '点选页面元素…（Esc 取消）' : '⌖ 选取元素'}
        </button>
        <button className="btn small" onClick={() => void attachPage()}>
          ▤ 附加整页
        </button>
      </div>
      {error && <div className="browser-error">{error}</div>}
      <webview ref={ref as React.Ref<never>} className="webview" src={HOME} partition="persist:wren-browser" />
    </aside>
  )
}
