import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startAcpTurn } from './index'
import type {
  AcpContinuationAuthorization,
  AcpModelToolSpec,
  AcpToolResponse,
  AcpTurnLogger
} from './types'

const enabled = process.env.WRITELLM_ACP_LIVE === 'opencode'
const liveIt = enabled ? it : it.skip
const temporaryDirectories: string[] = []

function logger(): AcpTurnLogger {
  return { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as AcpTurnLogger
}

function toolResponse(continuation: 'continue' | 'pause_for_review'): AcpToolResponse {
  return {
    type: 'tool_response',
    schemaVersion: 2,
    requestId: '33333333-3333-4333-8333-333333333333',
    projectSessionId: '44444444-4444-4444-8444-444444444444',
    agentSessionId: '55555555-5555-4555-8555-555555555555',
    agentRunId: '66666666-6666-4666-8666-666666666666',
    toolCallId: 'live-tool',
    modelRequestId: 'live-model-1',
    ok: true,
    toolName: 'read_section',
    data: { continuation, value: 'fixture-result' }
  } as unknown as AcpToolResponse
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true })
    })
  )
})

describe('OpenCode live ACP transport', () => {
  liveIt(
    'runs prompt-only turns and reloads the returned session',
    async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'writellm-acp-opencode-'))
      temporaryDirectories.push(cwd)
      const log = { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as AcpTurnLogger
      const firstEvents: string[] = []
      const first = await startAcpTurn({
        harnessId: 'opencode',
        cwd,
        prompt: 'Reply with exactly ACP_OK and nothing else. Do not use tools.',
        tools: [
          {
            name: 'read_section',
            description: 'This optional tool must not be advertised without MCP-over-ACP.',
            parameters: { type: 'object', properties: {}, additionalProperties: false }
          }
        ],
        onToolRequest: vi.fn(),
        authorizeContinuation: vi.fn(),
        toolTransport: 'prompt-only',
        logger: log,
        onEvent: (event) => {
          if (event.type === 'text') firstEvents.push(event.text)
        }
      })

      expect(first.transportMode).toBe('prompt-only')
      expect(first.stopReason).toBe('end_turn')
      expect(first.sessionId.length).toBeGreaterThan(0)
      expect(firstEvents.join('')).toContain('ACP_OK')

      const secondEvents: string[] = []
      const second = await startAcpTurn({
        harnessId: 'opencode',
        cwd,
        sessionId: first.sessionId,
        prompt: 'Reply with exactly SECOND_OK and nothing else. Do not use tools.',
        logger: log,
        onEvent: (event) => {
          if (event.type === 'text') secondEvents.push(event.text)
        }
      })
      expect(second.sessionId).toBe(first.sessionId)
      expect(second.stopReason).toBe('end_turn')
      expect(secondEvents.join('')).toContain('SECOND_OK')
      expect(secondEvents.join('')).not.toContain('ACP_OK')
    },
    180_000
  )

  liveIt(
    'executes a typed tool and Main continuation through ordinary stdio MCP',
    async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'writellm-acp-opencode-mcp-'))
      temporaryDirectories.push(cwd)
      const tools: AcpModelToolSpec[] = [
        {
          name: 'read_section',
          description: 'Return one harmless fixed fixture. Do not access any file.',
          parameters: { type: 'object', properties: {}, additionalProperties: false }
        }
      ]
      const onToolRequest = vi.fn(async () => toolResponse('continue'))
      const authorizeContinuation = vi.fn(
        async (): Promise<AcpContinuationAuthorization> => ({
          modelRequestId: 'live-model-2',
          systemPrompt: 'Use only the writellm read_section fixture. Do not access files.',
          activeToolGroups: [],
          runtimeMessageBudgetTokens: 1_000,
          tools
        })
      )
      const text: string[] = []

      const result = await startAcpTurn({
        harnessId: 'opencode',
        cwd,
        prompt:
          'Call the writellm read_section tool exactly once with empty arguments. Do not use any other tool. After its result, reply with exactly MCP_OK.',
        continuationSystemPrompt:
          'Use only the writellm read_section fixture. Do not access files.',
        modelRequestId: 'live-model-1',
        runtimeMessageBudgetTokens: 1_000,
        activeToolGroups: [],
        tools,
        requireTools: true,
        toolTransport: 'stdio',
        logger: logger(),
        onEvent: (event) => {
          if (event.type === 'text') text.push(event.text)
        },
        onToolRequest,
        authorizeContinuation
      })

      expect(result.transportMode).toBe('mcp-stdio')
      expect(result.stopReason).toBe('end_turn')
      expect(onToolRequest).toHaveBeenCalledOnce()
      expect(authorizeContinuation).toHaveBeenCalledOnce()
      expect(text.join('')).toContain('MCP_OK')
    },
    180_000
  )
})
