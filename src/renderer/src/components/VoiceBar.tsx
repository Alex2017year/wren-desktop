import { useCallback, useEffect, useRef, useState } from 'react'
import type { VoiceState } from '@shared/types'
import { IconMic, IconX } from './icons'
import { blobToWav } from '../wav'

/** Stop recording after this much quiet following speech. */
const SILENCE_MS = 700
/** Give up waiting for speech after this long. */
const NO_SPEECH_MS = 6000
const MAX_MS = 30000
/** RMS level (0..1) that counts as speech. */
const SPEECH_LEVEL = 0.04

function pickMime(): string {
  for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'])
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) return t
  return ''
}

/**
 * The voice bar: opens on the global shortcut, listens until the user stops talking, then shows
 * what Wren heard and what it did. Typing works too, for when the mic is off or the room is loud.
 */
export function VoiceBar(): React.JSX.Element {
  const [state, setState] = useState<VoiceState>({ phase: 'idle', mode: 'drive', sttReady: false })
  const [recording, setRecording] = useState(false)
  const [level, setLevel] = useState(0)
  const [typed, setTyped] = useState('')
  const [micError, setMicError] = useState<string | null>(null)
  const stopRef = useRef<((send: boolean) => void) | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void window.wren.voice.state().then(setState)
    return window.wren.voice.onState(setState)
  }, [])

  const listen = useCallback(async () => {
    stopRef.current?.(false)
    setMicError(null)
    const s = await window.wren.voice.state()
    if (!s.sttReady) {
      inputRef.current?.focus()
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch {
      setMicError('用不了麦克风。可以在系统设置里允许 Wren 使用麦克风，或直接打字。')
      inputRef.current?.focus()
      return
    }
    const mime = pickMime()
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
    const chunks: Blob[] = []
    const ctx = new AudioContext()
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    ctx.createMediaStreamSource(stream).connect(analyser)
    const buf = new Float32Array(analyser.fftSize)
    const started = performance.now()
    let spoke = false
    let lastLoud = started
    let send = true
    let raf = 0
    const finish = (shouldSend: boolean): void => {
      send = shouldSend
      if (rec.state !== 'inactive') rec.stop()
    }
    stopRef.current = finish
    const tick = (): void => {
      analyser.getFloatTimeDomainData(buf)
      let sum = 0
      for (const v of buf) sum += v * v
      const rms = Math.sqrt(sum / buf.length)
      setLevel(Math.min(1, rms * 8))
      const now = performance.now()
      if (rms > SPEECH_LEVEL) {
        spoke = true
        lastLoud = now
      }
      if ((spoke && now - lastLoud > SILENCE_MS) || now - started > MAX_MS) return finish(true)
      if (!spoke && now - started > NO_SPEECH_MS) return finish(false)
      raf = requestAnimationFrame(tick)
    }
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data)
    rec.onstop = async () => {
      cancelAnimationFrame(raf)
      stream.getTracks().forEach((t) => t.stop())
      void ctx.close()
      setRecording(false)
      setLevel(0)
      if (stopRef.current === finish) stopRef.current = null
      if (!send || !spoke || !chunks.length) return
      const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' })
      // Every engine reads WAV, and DeepSeek reads nothing Chromium records natively (WebM).
      let wav: Uint8Array
      try {
        wav = await blobToWav(blob)
      } catch {
        await window.wren.voice.audio(await blob.arrayBuffer(), blob.type)
        return
      }
      await window.wren.voice.audio(wav.buffer as ArrayBuffer, 'audio/wav')
    }
    rec.start(250)
    setRecording(true)
    raf = requestAnimationFrame(tick)
  }, [])

  useEffect(() => window.wren.voice.onListen(() => void listen()), [listen])

  const close = useCallback(() => {
    stopRef.current?.(false)
    void window.wren.voice.close()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  const submitTyped = (): void => {
    const t = typed.trim()
    if (!t) return
    stopRef.current?.(false)
    setTyped('')
    void window.wren.voice.text(t)
  }

  const busy = state.phase === 'transcribing' || state.phase === 'working'
  const line = micError
    ? micError
    : recording
      ? '在听…说完停一下就好'
      : state.status ?? (!state.sttReady && state.phase === 'listening' ? '还没设置语音识别，可以直接打字，或在设置的「语音操控」里填好接口。' : '')

  return (
    <div className="voice-bar">
      <div className="voice-top">
        <button
          className={`voice-mic${recording ? ' on' : ''}`}
          style={recording ? { boxShadow: `0 0 0 ${4 + level * 14}px rgba(224, 121, 75, 0.25)` } : undefined}
          onClick={() => (recording ? stopRef.current?.(true) : void listen())}
          disabled={busy}
          title={recording ? '说完了' : '开始说'}
        >
          <IconMic />
        </button>
        <input
          ref={inputRef}
          className="voice-input"
          value={typed}
          placeholder={state.heard ? `「${state.heard}」` : state.mode === 'guide' ? '问我在哪里点，比如：怎么打开蓝牙' : '说或打字，比如：往下滚 / 打开 Safari / 帮我把这页存成 PDF'}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) submitTyped()
          }}
          disabled={busy}
        />
        <div className="voice-modes" role="radiogroup" aria-label="模式">
          <button className={state.mode === 'drive' ? 'on' : ''} onClick={() => void window.wren.voice.setMode('drive')} title="Wren 直接替你操作">
            执行
          </button>
          <button className={state.mode === 'guide' ? 'on' : ''} onClick={() => void window.wren.voice.setMode('guide')} title="Wren 只在屏幕上指给你看，不动手">
            指引
          </button>
        </div>
        <button className="voice-close" onClick={close} title="关闭（Esc）">
          <IconX />
        </button>
      </div>
      <div className={`voice-line${state.phase === 'error' || micError ? ' bad' : ''}`}>
        {busy && <span className="voice-spin" />}
        <span>{state.reply ?? line}</span>
      </div>
      {state.phase === 'done' && state.conversationId && (
        <div className="voice-actions">
          <button onClick={() => void window.wren.voice.openConversation()}>打开对话</button>
          <button onClick={close}>关闭</button>
        </div>
      )}
      {busy && state.phase === 'working' && (
        <div className="voice-actions">
          <button onClick={() => void window.wren.voice.cancel()}>停止</button>
        </div>
      )}
    </div>
  )
}
