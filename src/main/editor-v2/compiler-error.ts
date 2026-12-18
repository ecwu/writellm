const messages = {
  unavailable: 'The offline compiler is unavailable.',
  cancelled: 'Compilation was cancelled.',
  limit: 'The manuscript exceeded a compilation limit.',
  timeout: 'The manuscript took too long to compile.',
  source: 'The compiler received invalid manuscript files.',
  tex: 'LaTeX could not compile the manuscript.',
  glyph: 'A manuscript character is missing from the selected fonts.',
  reference: 'The manuscript contains unresolved references or citations.',
  asset: 'A resource required by the manuscript is missing.',
  unstable: 'LaTeX numbering did not converge.',
  output: 'The compiler returned incomplete or invalid output.'
} as const
type Code = keyof typeof messages

export class V2CompileError extends Error {
  constructor(
    readonly code: Code,
    readonly line?: number,
    cause?: unknown
  ) {
    super(messages[code], cause === undefined ? undefined : { cause })
    this.name = 'V2CompileError'
  }
}

export function requireActive(signal: AbortSignal): void {
  if (signal.aborted) throw new V2CompileError('cancelled')
}
