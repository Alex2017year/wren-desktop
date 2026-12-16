import { dialog } from 'electron'
import { z } from 'zod'
import type { MacHelper, AXTree, RunningApp } from '../computer/macHelper'
import type { ScreenCapturer } from '../computer/screen'
import { formatAXTree } from '../computer/axFormat'
import { defineTool, text, ToolDeclined, type ToolSpec } from './types'

/** Accessibility-based tools: read and drive native apps by element ref instead of by pixel. */
export function macTools(helper: MacHelper, capturer: ScreenCapturer): ToolSpec[] {
  return [
    defineTool({
      name: 'mac_list_apps',
      group: 'mac',
      description: 'List running apps with a UI (name, bundle id, pid, which is frontmost).',
      schema: z.object({}),
      describe: () => '列出运行中的应用',
      run: async () => {
        const apps = await helper.call<RunningApp[]>('apps')
        return text(
          apps
            .map((a) => `${a.active ? '* ' : '  '}${a.name} (${a.bundleId}, pid ${a.pid})${a.hidden ? ' [hidden]' : ''}`)
            .join('\n')
        )
      }
    }),
    defineTool({
      name: 'mac_open_app',
      group: 'mac',
      description: 'Launch or bring to front an app by name (e.g. "Notes") or bundle id (e.g. "com.apple.Notes").',
      schema: z.object({ app: z.string().min(1) }),
      describe: (i) => `打开 ${i.app}`,
      run: async (i, ctx) => {
        await ctx.ensureComputerSession(`打开 ${i.app}`)
        const r = await helper.call<{ name: string; pid: number }>('open_app', { app: i.app }, 20000)
        return text(`${r.name} is frontmost (pid ${r.pid}).`)
      }
    }),
    defineTool({
      name: 'mac_ax_tree',
      group: 'mac',
      description:
        'Accessibility tree of an app (default: the frontmost app): roles, labels, values and a ref per element, ' +
        'plus @(x,y) centres in screenshot pixels. Prefer this over screenshots to find controls in native apps. ' +
        'Refs stay valid until the next mac_ax_tree call for that app.',
      schema: z.object({
        app: z.string().optional().describe('App name, bundle id or pid; default frontmost'),
        max_depth: z.number().int().min(1).max(60).optional(),
        max_nodes: z.number().int().min(20).max(3000).optional(),
        window_only: z.boolean().optional().describe('Only the focused window (skips the menu bar). Default true.')
      }),
      describe: (i) => `读取 ${i.app ?? '前台应用'} 的界面结构`,
      run: async (i) => {
        const tree = await helper.call<AXTree>('ax_tree', {
          app: i.app ?? '',
          maxDepth: i.max_depth ?? 25,
          maxNodes: i.max_nodes ?? 600,
          windowOnly: i.window_only ?? true
        }, 30000)
        return text(formatAXTree(tree, capturer.geometry()))
      }
    }),
    defineTool({
      name: 'mac_ax_action',
      group: 'mac',
      description:
        'Act on an Accessibility element by ref from mac_ax_tree: press (buttons, menu items, checkboxes), ' +
        'focus, set_value (text fields), show_menu, raise (windows), increment, decrement, confirm, cancel.',
      schema: z.object({
        ref: z.string().regex(/^a\d+\.\d+$/),
        action: z.enum(['press', 'focus', 'set_value', 'show_menu', 'raise', 'increment', 'decrement', 'confirm', 'cancel']),
        value: z.string().optional().describe('For set_value')
      }),
      describe: (i) => `${i.action} ${i.ref}`,
      run: async (i, ctx) => {
        await ctx.ensureComputerSession(`${i.action} ${i.ref}`)
        const r = await helper.call<{ message?: string }>('ax_action', { ref: i.ref, action: i.action, value: i.value ?? '' })
        return text(r?.message ?? 'OK')
      }
    })
  ]
}

/** Tools that talk to the user rather than the world. */
export function controlTools(): ToolSpec[] {
  return [
    defineTool({
      name: 'ask_user_confirmation',
      group: 'control',
      description:
        'Ask the user to approve a consequential action before you do it: buying or paying, sending a message or email, ' +
        'posting publicly, deleting data, changing account or security settings, or entering personal data on a site. ' +
        'Returns "approved" or "declined".',
      schema: z.object({
        action: z.string().min(1).describe('What you are about to do, in the user\'s language'),
        details: z.string().optional().describe('Recipient, amount, site, and anything else they should check')
      }),
      describe: () => '请你确认',
      run: async (i) => {
        const r = await dialog.showMessageBox({
          type: 'question',
          buttons: ['同意', '不同意'],
          defaultId: 1,
          cancelId: 1,
          title: 'Wren 请你确认',
          message: i.action,
          detail: i.details ?? ''
        })
        if (r.response !== 0) throw new ToolDeclined('The user declined. Do not do this; ask what they want instead.')
        return text('approved')
      }
    })
  ]
}
