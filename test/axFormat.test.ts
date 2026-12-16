import { describe, expect, it } from 'vitest'
import { formatAXTree } from '../src/main/computer/axFormat'
import { geometryFor } from '../src/main/computer/geometry'

describe('formatAXTree', () => {
  it('renders roles, labels, refs and screenshot coordinates', () => {
    const g = geometryFor({ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 1 }, 1440)
    const out = formatAXTree(
      {
        app: { name: 'Notes', pid: 42, bundleId: 'com.apple.Notes' },
        truncated: false,
        nodes: [
          { ref: 'a1.1', depth: 0, role: 'AXWindow', title: 'Notes' },
          { ref: 'a1.2', depth: 1, role: 'AXButton', description: 'New Note', frame: { x: 100, y: 50, width: 20, height: 20 } },
          { ref: 'a1.3', depth: 1, role: 'AXTextArea', value: 'hello "world"', focused: true },
          { ref: 'a1.4', depth: 1, role: 'AXButton', title: 'Delete', enabled: false }
        ]
      },
      g
    )
    expect(out).toContain('App: Notes (com.apple.Notes, pid 42)')
    expect(out).toContain('  - button "New Note" [ref=a1.2] @(110,60)')
    expect(out).toContain(`value="hello 'world'"`)
    expect(out).toContain('[focused]')
    expect(out).toContain('[ref=a1.4] [disabled]')
  })
})
