import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startAcpTurn } from './index'
import type { AcpTurnError } from './errors'
import type {
  AcpContinuationAuthorization,
  AcpModelToolSpec,
  AcpToolResponse,
  AcpTurnLogger
} from './types'

const enabled = process.env.WRITELLM_ACP_LIVE === 'codex'
const liveIt = enabled ? it : it.skip
const missingAdapterIt = process.env.WRITELLM_ACP_LIVE === 'codex-missing' ? it : it.skip
const temporaryDirectories: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(async (directory) => {
      await rm(directory, { recursive: true, force: true })
    })
  )
})

function logger(): AcpTurnLogger {
  return { error: vi.fn(), info: vi.fn(), warn: vi.fn() } as unknown as AcpTurnLogger
}

function response(continuation: 'continue' | 'pause_for_review'): AcpToolResponse {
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

describe('Codex live ACP transport', () => {
  liveIt(
    'runs prompt-only turns with initial instructions and reloads the session',
    async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'writellm-acp-codex-'))
      temporaryDirectories.push(cwd)
      const log = logger()
      const firstEvents: string[] = []
      const first = await startAcpTurn({
        harnessId: 'codex',
        cwd,
        prompt: 'Reply with exactly CODEX_OK and nothing else. Do not use tools.',
        systemPrompt: 'Follow the user request. Do not access files or use tools.',
        logger: log,
        onEvent: (event) => {
          if (event.type === 'text') firstEvents.push(event.text)
        }
      })

      expect(first.transportMode).toBe('prompt-only')
      expect(first.stopReason).toBe('end_turn')
      expect(firstEvents.join('')).toContain('CODEX_OK')

      const secondEvents: string[] = []
      const second = await startAcpTurn({
        harnessId: 'codex',
        cwd,
        sessionId: first.sessionId,
        prompt: 'Reply with exactly CODEX_SECOND_OK and nothing else. Do not use tools.',
        systemPrompt: 'Follow the user request. Do not access files or use tools.',
        logger: log,
        onEvent: (event) => {
          if (event.type === 'text') secondEvents.push(event.text)
        }
      })
      expect(second.sessionId).toBe(first.sessionId)
      expect(second.stopReason).toBe('end_turn')
      expect(secondEvents.join('')).toContain('CODEX_SECOND_OK')
      expect(secondEvents.join('')).not.toContain('CODEX_OK')
    },
    180_000
  )

  liveIt(
    'fails closed when MCP permission identity cannot be verified',
    async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'writellm-acp-codex-mcp-'))
      temporaryDirectories.push(cwd)
      const tools: AcpModelToolSpec[] = [
        {
          name: 'read_section',
          description: 'Return a harmless fixed fixture. Do not access any file.',
          parameters: { type: 'object', properties: {}, additionalProperties: false }
        }
      ]
      const onToolRequest = vi.fn(async () => response('continue'))
      const log = { error: vi.fn(), info: vi.fn(), warn: vi.fn() }
      const authorizeContinuation = vi.fn(
        async (): Promise<AcpContinuationAuthorization> => ({
          modelRequestId: 'live-model-2',
          systemPrompt:
            'Use only the writellm read_section fixture tool when asked. Do not access files.',
          activeToolGroups: [],
          runtimeMessageBudgetTokens: 1_000,
          tools
        })
      )
      const toolEvents: unknown[] = []
      let failure: unknown
      try {
        await startAcpTurn({
          harnessId: 'codex',
          cwd,
          prompt:
            'Call the writellm read_section tool exactly once with empty arguments. Do not use any other tool. After its result, reply with exactly MCP_OK.',
          systemPrompt:
            'Use only the writellm read_section fixture tool when asked. Do not access files.',
          modelRequestId: 'live-model-1',
          runtimeMessageBudgetTokens: 1_000,
          activeToolGroups: [],
          tools,
          requireTools: true,
          toolTransport: 'mcp-over-acp',
          logger: log as unknown as AcpTurnLogger,
          onEvent: (event) => {
            if (event.type === 'tool_call') toolEvents.push(event)
          },
          onToolRequest,
          authorizeContinuation
        })
      } catch (error) {
        failure = error
      }

      expect(failure).toMatchObject({ code: 'ACP_PERMISSION_DENIED' })
      expect(onToolRequest).not.toHaveBeenCalled()
      expect(authorizeContinuation).not.toHaveBeenCalled()
      expect(toolEvents).toContainEqual(expect.objectContaining({ status: 'failed' }))
      expect(log.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'acp.mcp.request_received', method: 'server/discover' }),
        'ACP MCP request received'
      )
      expect(log.info).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'acp.mcp.request_received', method: 'tools/list' }),
        'ACP MCP request received'
      )
    },
    180_000
  )

  liveIt(
    'rejects stdio MCP permission without verifiable server identity',
    async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'writellm-acp-codex-stdio-mcp-'))
      temporaryDirectories.push(cwd)
      const tools: AcpModelToolSpec[] = [
        {
          name: 'read_section',
          description: 'Return one harmless fixed fixture. Do not access any file.',
          parameters: { type: 'object', properties: {}, additionalProperties: false }
        }
      ]
      const onToolRequest = vi.fn(async () => response('continue'))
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

      let failure: unknown
      try {
        await startAcpTurn({
          harnessId: 'codex',
          cwd,
          prompt:
            'Call the writellm read_section tool exactly once with empty arguments. Do not use any other tool. After its result, reply with exactly MCP_OK.',
          systemPrompt: 'Use only the writellm read_section fixture. Do not access files.',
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
      } catch (error) {
        failure = error
      }

      expect(failure).toMatchObject({ code: 'ACP_PERMISSION_DENIED' })
      expect(onToolRequest).not.toHaveBeenCalled()
      expect(authorizeContinuation).not.toHaveBeenCalled()
    },
    180_000
  )

  missingAdapterIt('preserves a real missing-adapter spawn failure', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'writellm-acp-codex-missing-'))
    temporaryDirectories.push(cwd)
    const originalPath = process.env.PATH
    process.env.PATH = cwd
    let failure: unknown
    try {
      await startAcpTurn({
        harnessId: 'codex',
        cwd,
        prompt: 'This prompt must not run because the adapter is unavailable.',
        logger: logger()
      })
    } catch (error) {
      failure = error
    } finally {
      if (originalPath === undefined) delete process.env.PATH
      else process.env.PATH = originalPath
    }

    expect(failure).toBeInstanceOf(Error)
    expect(failure).toMatchObject({ code: 'ACP_LAUNCH_FAILED' })
    expect((failure as Error).message).toContain('installation and PATH')
    expect((failure as AcpTurnError & { cause?: NodeJS.ErrnoException }).cause?.code).toBe('ENOENT')
  })
})
