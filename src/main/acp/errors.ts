export type AcpTurnErrorCode =
  | 'ACP_UNSUPPORTED_HARNESS'
  | 'ACP_LAUNCH_FAILED'
  | 'ACP_PROTOCOL_UNSUPPORTED'
  | 'ACP_PROTOCOL_ERROR'
  | 'ACP_SAFE_MODE_UNAVAILABLE'
  | 'ACP_SYSTEM_PROMPT_UNSUPPORTED'
  | 'ACP_MCP_UNSUPPORTED'
  | 'ACP_CONTINUATION_UNSUPPORTED'
  | 'ACP_PERMISSION_DENIED'
  | 'ACP_SESSION_UNAVAILABLE'
  | 'ACP_MODEL_UNAVAILABLE'
  | 'ACP_MODEL_SELECTION_UNAVAILABLE'
  | 'ACP_MODEL_SELECTION_CHANGED'
  | 'ACP_PROMPT_UNSUPPORTED'
  | 'ACP_AUTH_REQUIRED'
  | 'ACP_TIMEOUT'
  | 'ACP_CANCELLED'
  | 'ACP_TRANSPORT_FAILED'

export class AcpTurnError extends Error {
  readonly code: AcpTurnErrorCode

  constructor(code: AcpTurnErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'AcpTurnError'
    this.code = code
  }
}

export function acpError(code: AcpTurnErrorCode, cause?: unknown): AcpTurnError {
  const messages: Record<AcpTurnErrorCode, string> = {
    ACP_UNSUPPORTED_HARNESS: 'The selected harness is not supported.',
    ACP_LAUNCH_FAILED:
      'The selected harness could not be started. Check its installation and PATH, then try again.',
    ACP_PROTOCOL_UNSUPPORTED: 'The selected harness does not support the required ACP version.',
    ACP_PROTOCOL_ERROR: 'The selected harness sent an invalid ACP response.',
    ACP_SAFE_MODE_UNAVAILABLE:
      'The selected harness does not offer or confirm the interaction profile required for this turn.',
    ACP_SYSTEM_PROMPT_UNSUPPORTED:
      'The selected harness cannot receive the required ACP system instructions.',
    ACP_MCP_UNSUPPORTED: 'The selected harness cannot use WriteLLM tools over ACP.',
    ACP_CONTINUATION_UNSUPPORTED:
      'The selected harness cannot apply the authorized continuation. Review the conversation before continuing.',
    ACP_PERMISSION_DENIED:
      'The selected harness requires tool permission that is unavailable. Review its permission settings and try again.',
    ACP_SESSION_UNAVAILABLE:
      'The selected harness session is unavailable. Start a new conversation and try again.',
    ACP_MODEL_UNAVAILABLE: 'The selected harness did not advertise a usable native model catalog.',
    ACP_MODEL_SELECTION_UNAVAILABLE:
      'The saved harness model or reasoning effort is unavailable. Select them again before continuing.',
    ACP_MODEL_SELECTION_CHANGED:
      'The harness changed the selected model or reasoning effort during the run. Review the selection and try again.',
    ACP_PROMPT_UNSUPPORTED:
      'The selected harness cannot accept this prompt content without omitting attachments or editor context.',
    ACP_AUTH_REQUIRED: 'Sign in to the selected harness, then try again.',
    ACP_TIMEOUT: 'The selected harness did not respond in time. Try again.',
    ACP_CANCELLED: 'The ACP turn was cancelled.',
    ACP_TRANSPORT_FAILED: 'The selected harness connection failed. Try again.'
  }
  return new AcpTurnError(code, messages[code], cause === undefined ? undefined : { cause })
}

export function asAcpTurnError(error: unknown, fallback: AcpTurnErrorCode): AcpTurnError {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (typeof current === 'object' && current !== null && !seen.has(current)) {
    if (current instanceof AcpTurnError) return current
    seen.add(current)
    current = 'cause' in current ? current.cause : undefined
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code
    if (code === -32000) return acpError('ACP_AUTH_REQUIRED', error)
    if (code === -32002) return acpError('ACP_SESSION_UNAVAILABLE', error)
    if (code === -32601 || code === -32602) return acpError('ACP_PROTOCOL_ERROR', error)
    if (code === 'ENOENT' || code === 'EACCES' || code === 'EINVAL') {
      return acpError('ACP_LAUNCH_FAILED', error)
    }
  }
  return acpError(fallback, error)
}
