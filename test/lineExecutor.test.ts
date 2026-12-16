import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))
const { LineExecutor } = await import('../src/main/voice/lineExecutor')

// Screenshot is half the size of the screen: a screenshot pixel covers 2×2 points; actions aim at its center.
const geometry = { displayId: 1, width: 500, height: 300, originX: 0, originY: 0, scaleX: 2, scaleY: 2 } as never
const frame = { image: { mediaType: 'image/jpeg' as const, data: '' }, geometry }

function helper(fail: Set<string> = new Set()) {
  const calls: Array<[string, Record<string, unknown>]> = []
  return {
    calls,
    call: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
      calls.push([cmd, args])
      if (fail.has(cmd)) throw new Error(`${cmd} refused`)
      if (cmd.startsWith('bg_')) return { method: 'ax-press' }
      return 'OK'
    })
  }
}

describe('line executor', () => {
  it('clicks in the background at screen points, without moving the pointer', async () => {
    const h = helper()
    const ex = new LineExecutor({ helper: h as never, confirm: async () => true })
    const r = await ex.run({ verb: 'click', x: 100, y: 50, button: 'left', count: 1 }, { frame, refs: new Map() })
    expect(h.calls).toEqual([['bg_click', { x: 201, y: 101, button: 'left', count: 1 }]])
    expect(r).toContain('ax-press')
    expect(ex.movedPointer).toBe(false)
  })

  it('falls back to the real pointer when background input is refused', async () => {
    const h = helper(new Set(['bg_click']))
    const ex = new LineExecutor({ helper: h as never, confirm: async () => true })
    const r = await ex.run({ verb: 'click', x: 100, y: 50, button: 'left', count: 1 }, { frame, refs: new Map() })
    expect(h.calls.map((c) => c[0])).toEqual(['bg_click', 'click'])
    expect(h.calls[1][1]).toMatchObject({ x: 201, y: 101 })
    expect(r).toContain('pointer')
    expect(ex.movedPointer).toBe(true)
  })

  it('uses the real pointer from the start in drive mode', async () => {
    const h = helper()
    const ex = new LineExecutor({ helper: h as never, confirm: async () => true, mode: 'drive' })
    await ex.run({ verb: 'scroll', x: 10, y: 10, direction: 'down', amount: 3 }, { frame, refs: new Map() })
    expect(h.calls[0]).toEqual(['scroll', { x: 21, y: 21, direction: 'down', amount: 3 }])
  })

  it('acts on table elements through their refs', async () => {
    const h = helper()
    const ex = new LineExecutor({ helper: h as never, confirm: async () => true })
    const refs = new Map([[4, 'a7.31']])
    await ex.run({ verb: 'press_el', id: 4 }, { frame, refs })
    await ex.run({ verb: 'type', id: 4, text: '北京' }, { frame, refs })
    expect(h.calls).toEqual([
      ['ax_action', { ref: 'a7.31', action: 'press', value: '' }],
      ['ax_action', { ref: 'a7.31', action: 'focus', value: '' }],
      ['bg_type', { text: '北京' }]
    ])
  })

  it('asks before a key that could send, and does not press it on no', async () => {
    const h = helper()
    const confirm = vi.fn(async () => false)
    const ex = new LineExecutor({ helper: h as never, confirm })
    await expect(ex.run({ verb: 'press', combo: 'return', count: 1 }, { frame, refs: new Map() })).rejects.toThrow(/declined/)
    expect(confirm).toHaveBeenCalledOnce()
    expect(h.calls).toEqual([])
  })

  it('opens an app and aims later keys at it', async () => {
    const h = helper()
    const ex = new LineExecutor({ helper: h as never, confirm: async () => true })
    await ex.run({ verb: 'open', app: 'Safari' }, { frame, refs: new Map() })
    expect(h.calls.map((c) => c[0])).toEqual(['open_app', 'bg_target'])
    expect(h.calls[1][1]).toEqual({ app: 'Safari' })
  })
})
