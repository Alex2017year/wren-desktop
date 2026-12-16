import { nativeImage, screen, type NativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ImageData } from '@shared/types'
import { geometryFor, regionToPhysical, type ShotGeometry } from './geometry'

const run = promisify(execFile)

/**
 * Captures the main display with macOS's `screencapture` tool. It needs the Screen Recording
 * permission (granted to the responsible app). The MVP drives the main display only.
 */
export class ScreenCapturer {
  /** Hide our own floating windows for the duration of a capture. */
  beforeCapture: () => void = () => {}
  afterCapture: () => void = () => {}

  constructor(private maxEdge: () => number) {}

  geometry(): ShotGeometry {
    const d = screen.getPrimaryDisplay()
    return geometryFor({ id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor }, this.maxEdge())
  }

  private async captureFull(): Promise<NativeImage> {
    const file = join(tmpdir(), `wren-shot-${process.pid}-${Date.now()}.png`)
    this.beforeCapture()
    try {
      await new Promise((r) => setTimeout(r, 60))
      // -x: no sound, -C: include the cursor, -D 1: main display, -t png
      await run('/usr/sbin/screencapture', ['-x', '-C', '-D', '1', '-t', 'png', file])
    } finally {
      this.afterCapture()
    }
    try {
      const img = nativeImage.createFromPath(file)
      if (img.isEmpty()) {
        throw new Error('Screen capture returned an empty image. Grant Screen Recording permission (see README) and restart Wren.')
      }
      return img
    } finally {
      await fs.rm(file, { force: true })
    }
  }

  async screenshot(): Promise<{ image: ImageData; geometry: ShotGeometry }> {
    const g = this.geometry()
    const full = await this.captureFull()
    const img = full.resize({ width: g.width, height: g.height, quality: 'good' })
    return { image: { mediaType: 'image/jpeg', data: img.toJPEG(85).toString('base64') }, geometry: g }
  }

  async zoom(region: readonly [number, number, number, number]): Promise<ImageData> {
    const g = this.geometry()
    const full = await this.captureFull()
    const size = full.getSize()
    // nativeImage reports size in points when it knows the scale factor; normalise to physical.
    const crop = regionToPhysical(
      { ...g, physicalWidth: size.width, physicalHeight: size.height },
      region
    )
    let part = full.crop(crop)
    const s = part.getSize()
    const scale = Math.min(1, g.width / s.width, g.height / s.height)
    if (scale < 1) part = part.resize({ width: Math.floor(s.width * scale), height: Math.floor(s.height * scale), quality: 'good' })
    return { mediaType: 'image/jpeg', data: part.toJPEG(88).toString('base64') }
  }
}
