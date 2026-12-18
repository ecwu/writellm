import type { Logger } from 'pino'

export type V2CompilerLog = Pick<Logger, 'warn'> & Partial<Pick<Logger, 'info'>>

export interface V2CompilerIsolationProfile {
  /** Stable cache identity for the verified engine, profile, and resources. */
  readonly identity: string
  /** Exchange the bounded compiler protocol inside the qualified isolation boundary. */
  run(input: Buffer, signal: AbortSignal, log?: V2CompilerLog): Promise<Buffer>
}

export interface V2CompilerIsolationBackend {
  readonly platform: NodeJS.Platform
  /** Verify local provisioning before resolving the profile for compilation. */
  loadProfile(): V2CompilerIsolationProfile
}
