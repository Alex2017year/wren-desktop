import { useEffect, useState } from 'react'
import type { HudState } from '@shared/types'

/** Floating status bar shown while Wren controls the Mac. Moving the mouse also stops it. */
export function Hud(): React.JSX.Element {
  const [state, setState] = useState<HudState>({ activity: '准备中…', paused: false })
  useEffect(() => window.wren.hud.onState(setState), [])
  return (
    <div className="hud">
      <span className="hud-dot" />
      <div className="hud-text">
        <div className="hud-title">{state.guide ? 'Wren 正在看你的屏幕' : 'Wren 正在操作你的 Mac'}</div>
        <div className="hud-activity">{state.activity}</div>
      </div>
      <button className="hud-stop" onClick={() => window.wren.hud.stop()} title="停止（⌘⇧⎋），移动鼠标也会停止">
        停止
      </button>
    </div>
  )
}
