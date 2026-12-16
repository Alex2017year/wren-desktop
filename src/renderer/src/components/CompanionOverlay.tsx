import { useEffect, useState } from 'react'
import type { CompanionMark } from '@shared/types'

/** Full-screen, click-through layer: rings where Wren is about to act or what it points at. */
export function CompanionOverlay(): React.JSX.Element {
  const [marks, setMarks] = useState<CompanionMark[]>([])
  useEffect(() => window.wren.companion.onMarks(setMarks), [])
  return (
    <div className="companion">
      {marks.map((m, i) => (
        <div key={`${i}-${m.x}-${m.y}`} className={`companion-mark ${m.kind}`} style={{ left: m.x, top: m.y }}>
          <span className="companion-ring" />
          {m.label && <span className="companion-label">{m.label}</span>}
        </div>
      ))}
    </div>
  )
}
