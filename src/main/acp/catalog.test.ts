import { describe, expect, it } from 'vitest'
import { AcpTurnError } from './errors'
import { ACP_LAUNCHERS, acpPreferredModeIds, getAcpLaunchSpec } from './catalog'

describe('ACP launcher catalog', () => {
  it('maps each current WriteLLM interaction mode to a constrained OpenCode profile', () => {
    const spec = getAcpLaunchSpec('opencode')

    expect(spec).toEqual({
      id: 'opencode',
      command: 'opencode',
      args: ['acp'],
      preferredModeIds: {
        ask: ['writellm-plan'],
        plan: ['writellm-plan'],
        write: ['writellm-write']
      }
    })
    expect(acpPreferredModeIds(spec, 'ask')).toEqual(['writellm-plan'])
    expect(acpPreferredModeIds(spec, 'plan')).toEqual(['writellm-plan'])
    expect(acpPreferredModeIds(spec, 'write')).toEqual(['writellm-write'])
  })

  it('returns the fixed Codex ACP adapter launcher', () => {
    expect(getAcpLaunchSpec('codex')).toEqual({
      id: 'codex',
      command: 'codex-acp',
      args: [],
      preferredModeId: 'read-only'
    })
  })

  it('returns frozen launch specs without a mutable command or argument override', () => {
    const spec = getAcpLaunchSpec('opencode')

    expect(Object.isFrozen(ACP_LAUNCHERS)).toBe(true)
    expect(Object.isFrozen(spec)).toBe(true)
    expect(Object.isFrozen(spec.args)).toBe(true)
    expect(Reflect.set(spec, 'command', 'sh')).toBe(false)
    expect(Reflect.set(spec, 'args', ['--help'])).toBe(false)
    expect(Reflect.set(spec.args, 0, '--help')).toBe(false)
    expect(spec.command).toBe('opencode')
    expect(spec.args).toEqual(['acp'])
  })

  it('rejects unknown harness IDs with a typed error code', () => {
    for (const id of ['unknown', '__proto__', 'constructor']) {
      expectUnsupportedRejection(id)
    }
  })
})

function expectUnsupportedRejection(id: string): void {
  try {
    getAcpLaunchSpec(id)
  } catch (error) {
    expect(error).toBeInstanceOf(AcpTurnError)
    expect((error as AcpTurnError).code).toBe('ACP_UNSUPPORTED_HARNESS')
    return
  }
  throw new Error(`Expected unsupported ACP harness ${id} to be rejected`)
}
