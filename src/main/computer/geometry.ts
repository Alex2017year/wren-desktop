// Coordinate handling for computer use. Pure functions so they can be unit-tested anywhere.
//
// Three spaces are involved:
//  - physical pixels: what `screencapture` produces (points × backing scale factor, 2 on Retina)
//  - points: macOS global coordinates used by CGEvent and the Accessibility API (top-left origin)
//  - screenshot pixels: the downscaled image the model sees; the model answers in this space.

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface DisplayInfo {
  id: number
  bounds: Rect
  scaleFactor: number
}

export interface ShotGeometry {
  displayId: number
  /** Size of the image sent to the model. */
  width: number
  height: number
  /** Top-left of the display in global points. */
  originX: number
  originY: number
  /** Points per screenshot pixel. */
  scaleX: number
  scaleY: number
  physicalWidth: number
  physicalHeight: number
}

/** Visual-token budget for one image on current Claude models: ceil(w/28) * ceil(h/28). */
export const MAX_VISUAL_TOKENS = 4784
export const MAX_LONG_EDGE = 2576

export function visualTokens(width: number, height: number): number {
  return Math.ceil(width / 28) * Math.ceil(height / 28)
}

/** Largest size with the same aspect ratio that fits maxEdge and the visual-token budget. */
export function fitScreenshot(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const edge = Math.min(maxEdge, MAX_LONG_EDGE)
  let scale = Math.min(1, edge / Math.max(width, height))
  let w = Math.max(1, Math.floor(width * scale))
  let h = Math.max(1, Math.floor(height * scale))
  while (visualTokens(w, h) > MAX_VISUAL_TOKENS) {
    scale *= 0.97
    w = Math.max(1, Math.floor(width * scale))
    h = Math.max(1, Math.floor(height * scale))
  }
  return { width: w, height: h }
}

export function geometryFor(display: DisplayInfo, maxEdge: number): ShotGeometry {
  const physicalWidth = Math.round(display.bounds.width * display.scaleFactor)
  const physicalHeight = Math.round(display.bounds.height * display.scaleFactor)
  const { width, height } = fitScreenshot(physicalWidth, physicalHeight, maxEdge)
  return {
    displayId: display.id,
    width,
    height,
    originX: display.bounds.x,
    originY: display.bounds.y,
    scaleX: display.bounds.width / width,
    scaleY: display.bounds.height / height,
    physicalWidth,
    physicalHeight
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

/** Screenshot pixel → global point. Clamped to the display. */
export function toScreenPoint(g: ShotGeometry, [x, y]: readonly [number, number]): { x: number; y: number } {
  const px = clamp(x, 0, g.width - 1)
  const py = clamp(y, 0, g.height - 1)
  return {
    x: Math.round((g.originX + (px + 0.5) * g.scaleX) * 100) / 100,
    y: Math.round((g.originY + (py + 0.5) * g.scaleY) * 100) / 100
  }
}

/** Global point → screenshot pixel (may fall outside the image when the point is on another display). */
export function toShotPoint(g: ShotGeometry, p: { x: number; y: number }): [number, number] {
  return [Math.floor((p.x - g.originX) / g.scaleX), Math.floor((p.y - g.originY) / g.scaleY)]
}

/** A zoom region in screenshot pixels → crop rectangle in physical pixels of the full capture. */
export function regionToPhysical(g: ShotGeometry, region: readonly [number, number, number, number]): Rect {
  const [x0, y0, x1, y1] = region
  const sx = g.physicalWidth / g.width
  const sy = g.physicalHeight / g.height
  const left = clamp(Math.min(x0, x1), 0, g.width)
  const top = clamp(Math.min(y0, y1), 0, g.height)
  const right = clamp(Math.max(x0, x1), 0, g.width)
  const bottom = clamp(Math.max(y0, y1), 0, g.height)
  return {
    x: Math.floor(left * sx),
    y: Math.floor(top * sy),
    width: Math.max(1, Math.round((right - left) * sx)),
    height: Math.max(1, Math.round((bottom - top) * sy))
  }
}
