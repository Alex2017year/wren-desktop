import { desktopCapturer, nativeImage, screen, type NativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ImageData } from '@shared/types'
import { geometryFor, regionToPhysical, type ShotGeometry } from './geometry'

const run = promisify(execFile)

/**
 * Captures the main display: with macOS's `screencapture` tool (needs the Screen Recording
 * permission, granted to the responsible app), or on Linux (X11) with Electron's desktopCapturer,
 * falling back to ImageMagick's `import`. The MVP drives the main display only.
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
    if (process.platform === 'linux') return this.captureLinux()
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

  private async captureLinux(): Promise<NativeImage> {
    const d = screen.getPrimaryDisplay()
    const size = { width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) }
    this.beforeCapture()
    try {
      await new Promise((r) => setTimeout(r, 30))
      try {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
        const src = sources.find((s) => s.display_id === String(d.id)) ?? sources[0]
        if (src && !src.thumbnail.isEmpty()) return src.thumbnail
      } catch {
        /* fall back to import */
      }
      const file = join(tmpdir(), `wren-shot-${process.pid}-${Date.now()}.png`)
      try {
        await run('import', ['-silent', '-window', 'root', '-crop', `${size.width}x${size.height}+0+0`, file])
        const img = nativeImage.createFromPath(file)
        if (!img.isEmpty()) return img
      } catch {
        /* reported below */
      } finally {
        await fs.rm(file, { force: true })
      }
      throw new Error('截不了屏。电脑控制目前只支持 X11 会话；或者安装 ImageMagick（sudo apt install imagemagick）再试。')
    } finally {
      this.afterCapture()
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
