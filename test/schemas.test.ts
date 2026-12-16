import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ dialog: {} }))
const { browserTools } = await import('../src/main/tools/browserTools')
const { macTools, controlTools } = await import('../src/main/tools/macTools')
const { inputSchema } = await import('../src/main/tools/types')
const { COMPUTER_TOOL_SCHEMA, MEMBER_SCHEMAS } = await import('../src/main/computer/driver')

describe('tool schemas', () => {
  it('every custom tool has an object JSON schema and a unique name', () => {
    const tools = [...browserTools({} as never), ...macTools({} as never, {} as never), ...controlTools()]
    const names = new Set<string>()
    for (const t of tools) {
      const s = inputSchema(t.schema)
      expect(s.type).toBe('object')
      expect(s.$schema).toBeUndefined()
      expect(names.has(t.name)).toBe(false)
      names.add(t.name)
      expect(t.name).toMatch(/^[a-z_]{1,64}$/)
    }
    expect(names.has('computer')).toBe(false)
  })

  it('covers the 17 computer toolset members', () => {
    expect(Object.keys(MEMBER_SCHEMAS)).toHaveLength(17)
    expect(inputSchema(COMPUTER_TOOL_SCHEMA).required).toEqual(['action'])
  })
})
