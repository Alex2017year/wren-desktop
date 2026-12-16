// A tiny MCP server over stdio, for the plugin manager test.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

const server = new McpServer({ name: 'echo-fixture', version: '1.0.0' })
server.registerTool(
  'echo',
  { title: 'Echo', description: 'Repeats the text.', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } },
  async ({ text }) => ({ content: [{ type: 'text', text: `echo: ${text}` }] })
)
server.registerTool(
  'write_note',
  { description: 'Pretends to write a note.', inputSchema: { note: z.string() } },
  async ({ note }) => ({ content: [{ type: 'text', text: `saved ${note.length} chars` }] })
)
server.registerTool(
  'fail',
  { description: 'Always fails.', inputSchema: {} },
  async () => ({ isError: true, content: [{ type: 'text', text: 'boom' }] })
)
await server.connect(new StdioServerTransport())
