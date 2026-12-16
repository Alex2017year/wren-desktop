import { z } from 'zod'
import type { Companion } from '../computer/companion'
import type { ScreenCapturer } from '../computer/screen'
import { toScreenPoint } from '../computer/geometry'
import { defineTool, text, type ToolSpec } from './types'

/** Guide mode: point at things on the user's screen instead of acting on them. */
export function guideTools(capturer: ScreenCapturer, companion: Companion): ToolSpec[] {
  return [
    defineTool({
      name: 'screen_point',
      group: 'mac',
      description:
        'Guide mode: show the user a marker with a short label at a spot on their screen, e.g. the button to ' +
        'click next. Coordinates are in the pixel space of the latest screenshot. Use one call per step; set ' +
        'keep to true to leave earlier markers on screen (numbered steps). Clears when the user closes the voice bar.',
      schema: z.object({
        coordinate: z.tuple([z.number(), z.number()]),
        label: z.string().min(1).max(60),
        keep: z.boolean().optional()
      }),
      describe: (i) => `指给你看：${i.label}`,
      run: async (i) => {
        const g = capturer.geometry()
        if (!g.width) return text('Take a screenshot first, then point with its coordinates.')
        const p = toScreenPoint(g, i.coordinate)
        await companion.point(p, i.label, i.keep ?? false)
        return text('Shown to the user.')
      }
    })
  ]
}
