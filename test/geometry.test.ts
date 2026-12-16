import { describe, expect, it } from 'vitest'
import { fitScreenshot, geometryFor, MAX_VISUAL_TOKENS, toScreenPoint, toShotPoint, visualTokens } from '../src/main/computer/geometry'

describe('screenshot geometry', () => {
  it('fits a Retina display under the long-edge and visual-token limits', () => {
    for (const [w, h] of [[2880, 1800], [3024, 1964], [5120, 2880], [1440, 900]]) {
      const s = fitScreenshot(w, h, 1456)
      expect(Math.max(s.width, s.height)).toBeLessThanOrEqual(1456)
      expect(visualTokens(s.width, s.height)).toBeLessThanOrEqual(MAX_VISUAL_TOKENS)
      expect(Math.abs(s.width / s.height - w / h)).toBeLessThan(0.01)
    }
  })

  it('maps screenshot pixels to screen points and back', () => {
    const g = geometryFor({ id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, scaleFactor: 2 }, 1456)
    const p = toScreenPoint(g, [g.width / 2, g.height / 2])
    expect(p.x).toBeGreaterThan(740)
    expect(p.x).toBeLessThan(772)
    const back = toShotPoint(g, p)
    expect(Math.abs(back[0] - g.width / 2)).toBeLessThanOrEqual(1)
    expect(Math.abs(back[1] - g.height / 2)).toBeLessThanOrEqual(1)
  })

  it('clamps coordinates outside the screenshot', () => {
    const g = geometryFor({ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 1 }, 1456)
    const p = toScreenPoint(g, [-50, 99999])
    expect(p.x).toBeGreaterThanOrEqual(0)
    expect(p.y).toBeLessThanOrEqual(900)
  })
})
