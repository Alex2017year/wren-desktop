import { z } from 'zod'
import { defineTool, text, type ToolSpec } from '../tools/types'
import { snapshotText, type ImHub } from './hub'

export function imTools(hub: ImHub): ToolSpec[] {
  return [
    defineTool({
      name: 'im_read_chat',
      group: 'im',
      description:
        'Read the chat that is open in an IM web app in the right panel (WhatsApp, Telegram, Slack, Discord…): ' +
        'chat name and the latest messages, newest last. Use it to see what the other person said before suggesting a reply.',
      schema: z.object({
        tab_id: z.string().optional().describe('IM tab id from im_list_tabs; default: the IM tab the user used last'),
        limit: z.number().int().min(1).max(60).optional().describe('How many recent messages, default 40')
      }),
      describe: () => '读取 IM 聊天',
      run: async (i) => {
        const s = await hub.snapshot(i.tab_id)
        if (!s) return text('No IM app is open in the right panel. Ask the user to open one (WhatsApp, Telegram, Slack…).')
        return text(snapshotText(s, i.limit ?? 40) + (s.inputFound ? '' : '\n(No chat input box found: the user may need to open a chat.)'))
      }
    }),
    defineTool({
      name: 'im_insert_reply',
      group: 'im',
      description:
        'Put a draft reply into the input box of the IM chat open in the right panel, so the user can edit and send it. ' +
        'This never sends the message; the user presses send. Use it when the user asks you to fill in, insert or use a reply.',
      schema: z.object({
        text: z.string().min(1).describe('The reply, written as the user, in the language of the chat'),
        replace: z.boolean().optional().describe('Replace what is already in the input box (default: append)'),
        tab_id: z.string().optional()
      }),
      describe: () => '把回复填进 IM 输入框',
      run: async (i) => {
        const r = await hub.insert(i.text, { tabId: i.tab_id, replace: i.replace })
        return text(`Inserted into the input box of "${r.chatTitle}". Not sent: the user will review and send it.`)
      }
    }),
    defineTool({
      name: 'im_list_tabs',
      group: 'im',
      description: 'List the IM web apps open in the right panel, with the chat currently open in each.',
      schema: z.object({}),
      describe: () => '列出打开的 IM',
      run: async () => {
        const states = hub.states()
        if (!states.length) return text('No IM tabs are open.')
        const active = hub.activeTabId()
        return text(
          states
            .map((s) => `${s.tabId}${s.tabId === active ? ' (last used)' : ''}: ${s.snapshot?.app ?? s.extensionId} — ${s.snapshot?.chatTitle || '(no chat open)'}`)
            .join('\n')
        )
      }
    })
  ]
}
