import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bundledAcpMcpHelperPath } from './helper-path'

describe('bundled ACP MCP helper path', () => {
  it('resolves the built helper in source and bundle layouts', () => {
    const helper = bundledAcpMcpHelperPath()

    expect(helper).toBe(resolve(process.cwd(), 'out/main/acp-mcp-stdio.js'))
    expect(statSync(helper).isFile()).toBe(true)
  })
})
