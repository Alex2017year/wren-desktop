import { z } from 'zod'
import type { MemorySettings } from '@shared/types'
import { defineTool, text, ToolDeclined, type ToolSpec } from '../tools/types'
import { KIND_LABEL, MEMORY_KINDS, SENSITIVE_EN, sensitiveKind } from './format'
import { MemoryFull, type MemoryStore } from './store'

const short = (s: string, n = 30): string => (s.length > n ? s.slice(0, n) + '…' : s)

/**
 * memory_write: Wren adds, changes or deletes a long-term note. Every call shows in the chat; with
 * auto-save off the user approves each one in a dialog ("always" lasts for the conversation).
 */
export function memoryTools(store: MemoryStore, settings: () => MemorySettings): ToolSpec[] {
  /** Conversations where the user chose "本对话都允许". */
  const allowed = new Set<string>()
  return [
    defineTool({
      name: 'memory_write',
      group: 'memory',
      description:
        'Keep, change or forget a long-term note about the user that later conversations should know: a lasting ' +
        'preference ("answers short, in Chinese"), a fact about them (role, team, tools they use), or ongoing work. ' +
        'action "add" needs text and kind; "update" needs id plus new text and/or kind; "delete" needs id. ' +
        'Ids are in the <memory> block of the system prompt. One fact per note, written in the user\'s language, ' +
        'as the user said it. Update a note instead of adding a near-duplicate.',
      schema: z.object({
        action: z.enum(['add', 'update', 'delete']),
        text: z.string().max(2000).optional().describe('The note, one sentence or short line (add, update)'),
        kind: z.enum(MEMORY_KINDS as [string, ...string[]]).optional().describe('preference | profile | project | other'),
        id: z.string().max(40).optional().describe('Note id from the <memory> block (update, delete)')
      }),
      describe: (i) =>
        i.action === 'add' ? `记下 “${short(i.text ?? '')}”` : i.action === 'update' ? `改记忆 ${i.id ?? ''} “${short(i.text ?? '')}”` : `忘掉 ${i.id ?? ''}`,
      run: async (i, ctx) => {
        const s = settings()
        if (!s.enabled) throw new ToolDeclined('Memory is turned off. Tell the user they can turn it on in 记忆.')
        const kind = i.kind as (typeof MEMORY_KINDS)[number] | undefined
        if (i.action !== 'add' && !i.id) throw new Error(`"${i.action}" needs the note id.`)
        if (i.action === 'add' && !i.text?.trim()) throw new Error('"add" needs text.')
        if (i.action === 'update' && i.text === undefined && !kind) throw new Error('"update" needs new text or kind.')
        if (i.text) {
          const why = sensitiveKind(i.text)
          if (why) throw new ToolDeclined(`Not saved: ${SENSITIVE_EN[why]}. Never keep secrets in memory; tell the user so.`)
        }
        const view = await store.read()
        const old = i.id ? view.items.find((x) => x.id === i.id) : undefined
        if (i.action !== 'add' && !old) throw new Error(`No note with id ${i.id}. Check the ids in the <memory> block.`)

        if (!s.autoSave && !allowed.has(ctx.conversationId)) {
          const title = i.action === 'add' ? 'Wren 想记下这条' : i.action === 'update' ? 'Wren 想改这条记忆' : 'Wren 想删掉这条记忆'
          const action =
            i.action === 'add'
              ? `${i.text}（${KIND_LABEL[kind ?? 'other']}）`
              : i.action === 'update'
                ? `原来：${old!.text}\n改成：${i.text ?? old!.text}`
                : old!.text
          const answer = await ctx.confirm({ title, action, details: '记忆会带进以后的每个对话，可以随时在「记忆」里查看、改或删。', allowAlways: true })
          if (answer === 'deny') throw new ToolDeclined('The user declined. Do not save this; carry on with the task.')
          if (answer === 'always') allowed.add(ctx.conversationId)
        }

        if (i.action === 'delete') {
          await store.remove(i.id!)
          return text(`Deleted note ${i.id}.`)
        }
        if (i.action === 'update') {
          const it = await store.update(i.id!, { text: i.text, kind }, 'model', ctx.conversationId)
          return text(`Updated note ${it.id}: ${it.text}`)
        }
        try {
          const r = await store.add({ text: i.text!, kind, source: 'model', convId: ctx.conversationId })
          return text(r.duplicate ? `Already saved as ${r.item.id}; nothing changed.` : `Saved as ${r.item.id}. The user can see, edit or delete it in 记忆.`)
        } catch (e) {
          if (e instanceof MemoryFull) throw new ToolDeclined(e.message)
          throw e
        }
      }
    })
  ]
}
