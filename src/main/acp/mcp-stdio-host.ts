import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { PassThrough, type Readable, type Writable } from 'node:stream'
import { acpError } from './errors'
import { WRITELLM_MCP_SERVER_NAME } from './mcp-bridge'
import type { AcpTurnLogger } from './types'

/**
 * Fixed environment contract shared with the bundled `mcp-stdio-entry.ts`
 * helper. The helper is a byte forwarder only and never receives project data.
 */
export const MCP_STDIO_RUN_AS_NODE_ENV = 'ELECTRON_RUN_AS_NODE'
export const MCP_STDIO_SOCKET_ENV = 'WRITELLM_MCP_STDIO_SOCKET'
export const MCP_STDIO_TOKEN_ENV = 'WRITELLM_MCP_STDIO_TOKEN'

export const MCP_STDIO_HANDSHAKE_VERSION = 1
export const MCP_STDIO_TOKEN_BYTES = 32
export const MCP_STDIO_MAX_HANDSHAKE_BYTES = 4 * 1024
export const MCP_STDIO_DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000
export const MCP_STDIO_MAX_TOKEN_LENGTH = 256

/** The helper must not forward protocol bytes before this frame arrives. */
export const MCP_STDIO_READY_FRAME = '{"ok":true}\n'

const MCP_STDIO_MAX_PRE_READY_BYTES = 64 * 1024
const UNIX_SOCKET_PATH_LIMIT = 100
const WINDOWS_PIPE_PREFIX = '\\\\.\\pipe\\'
const NEWLINE_BYTE = 0x0a

/** The ACP session-setup declaration for the bundled helper. */
export interface AcpMcpStdioDeclaration {
  name: string
  command: string
  args: string[]
  env: Array<{ name: string; value: string }>
}

/**
 * Main-owned view of one authenticated helper connection.
 *
 * `input` receives client-to-server MCP bytes forwarded by the helper.
 * `output` writes server-to-client MCP bytes back through the helper.
 */
export interface AcpMcpStdioChannel {
  readonly input: Readable
  readonly output: Writable
  readonly closed: Promise<void>
}

export type AcpMcpStdioFailureReason =
  | 'malformed_handshake'
  | 'authentication_failed'
  | 'handshake_timeout'
  | 'handshake_overflow'
  | 'pre_ready_overflow'
  | 'channel_attach_failed'
  | 'socket_error'

const FAILURE_MESSAGES: Record<AcpMcpStdioFailureReason, string> = {
  malformed_handshake: 'The local MCP stdio helper sent an invalid handshake.',
  authentication_failed: 'The local MCP stdio helper could not be authenticated.',
  handshake_timeout: 'The local MCP stdio helper did not authenticate in time.',
  handshake_overflow: 'The local MCP stdio helper handshake exceeded its size limit.',
  pre_ready_overflow: 'The local MCP stdio helper sent data before it was ready.',
  channel_attach_failed: 'The local MCP stdio channel could not be attached.',
  socket_error: 'The local MCP stdio socket failed.'
}

export class AcpMcpStdioHostError extends Error {
  readonly reason: AcpMcpStdioFailureReason

  constructor(reason: AcpMcpStdioFailureReason, options?: ErrorOptions) {
    super(FAILURE_MESSAGES[reason], options)
    this.name = 'AcpMcpStdioHostError'
    this.reason = reason
  }
}

export interface AcpMcpStdioHostOptions {
  /** Absolute path to the current application executable. */
  readonly executablePath: string
  /** Absolute path to the bundled byte-forwarder entry point. */
  readonly helperPath: string
  readonly logger: AcpTurnLogger
  /** Called once, after authentication and before the ready frame is sent. */
  readonly onChannel: (channel: AcpMcpStdioChannel) => void | Promise<void>
  readonly signal?: AbortSignal
  readonly handshakeTimeoutMs?: number
}

export interface AcpMcpStdioHost {
  readonly declaration: AcpMcpStdioDeclaration
  /**
   * Resolves `true` after one authenticated channel is attached and the ready
   * frame is sent. Resolves `false` when the host closes first. Never rejects.
   */
  readonly ready: Promise<boolean>
  /** Safe pre-ready failure, with the original cause retained in memory only. */
  readonly failure: AcpMcpStdioHostError | undefined
  readonly closed: boolean
  close(): Promise<void>
}

/**
 * Creates one request-scoped, owner-only local IPC host and returns the ACP
 * stdio declaration that points at the bundled helper.
 *
 * The host is single-use: a failed, timed-out, or extra helper connection
 * tears it down, and one authenticated channel is served until `close()`.
 */
export async function createAcpMcpStdioHost(
  options: AcpMcpStdioHostOptions
): Promise<AcpMcpStdioHost> {
  return await AcpMcpStdioHostImpl.create(options)
}

interface NormalizedOptions extends AcpMcpStdioHostOptions {
  readonly handshakeTimeoutMs: number
}

interface SocketLocation {
  readonly path: string
  readonly directory: string | undefined
  readonly ownsDirectory: boolean
}

type CloseReason = 'parent' | 'abort' | 'handshake_failed' | 'helper_closed' | 'socket_error'

type HandshakeParseResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly cause: unknown }

class AcpMcpStdioHostImpl implements AcpMcpStdioHost {
  readonly #options: NormalizedOptions
  readonly #location: SocketLocation
  readonly #server = createServer({ allowHalfOpen: true })
  readonly #token = randomBytes(MCP_STDIO_TOKEN_BYTES).toString('base64url')
  readonly #declaration: AcpMcpStdioDeclaration
  readonly #ready = Promise.withResolvers<boolean>()
  readonly #channelInput = new PassThrough()
  #readySettled = false
  #failure: AcpMcpStdioHostError | undefined
  #closed = false
  #established = false
  #closePromise: Promise<void> | undefined
  #serverClosePromise: Promise<void> | undefined
  #activeSocket: Socket | undefined
  #socketClosed: Promise<void> | undefined
  #channel: AcpMcpStdioChannel | undefined
  #handshakeTimer: NodeJS.Timeout | undefined
  #handshakeBuffer = Buffer.alloc(0)
  #handshakeBytes = 0
  #handshakeParsed = false
  #preReadyChunks: Buffer[] = []
  #preReadyBytes = 0
  #connectedAt = 0

  readonly #onParentAbort = (): void => {
    void this.#closeInternal('abort').catch((error: unknown) => {
      this.#options.logger.error(
        {
          err: sanitizeLocalError(error, 'MCP stdio host cleanup failed'),
          event: 'acp.mcp_stdio.close_failed'
        },
        'MCP stdio host cleanup failed'
      )
    })
  }

  private constructor(options: NormalizedOptions, location: SocketLocation) {
    this.#options = options
    this.#location = location
    this.#declaration = {
      name: WRITELLM_MCP_SERVER_NAME,
      command: options.executablePath,
      args: [options.helperPath],
      env: [
        { name: MCP_STDIO_RUN_AS_NODE_ENV, value: '1' },
        { name: MCP_STDIO_SOCKET_ENV, value: location.path },
        { name: MCP_STDIO_TOKEN_ENV, value: this.#token }
      ]
    }
    this.#channelInput.on('drain', () => {
      if (this.#established && !this.#closed) this.#activeSocket?.resume()
    })
  }

  static async create(options: AcpMcpStdioHostOptions): Promise<AcpMcpStdioHost> {
    const normalized = normalizeOptions(options)
    const location = await prepareSocketLocation()
    if (isAborted(normalized.signal)) {
      await removeSocketLocation(location, normalized.logger)
      throw acpError('ACP_CANCELLED', new Error('MCP stdio host creation was cancelled'))
    }

    const host = new AcpMcpStdioHostImpl(normalized, location)
    try {
      await host.#listen()
    } catch (error) {
      await host.#cleanupFailedStart()
      throw acpError('ACP_TRANSPORT_FAILED', error)
    }
    if (isAborted(normalized.signal)) {
      await host.close()
      throw acpError('ACP_CANCELLED', new Error('MCP stdio host creation was cancelled'))
    }
    return host
  }

  get declaration(): AcpMcpStdioDeclaration {
    return this.#declaration
  }

  get ready(): Promise<boolean> {
    return this.#ready.promise
  }

  get failure(): AcpMcpStdioHostError | undefined {
    return this.#failure
  }

  get closed(): boolean {
    return this.#closed
  }

  close(): Promise<void> {
    return this.#closeInternal('parent')
  }

  async #listen(): Promise<void> {
    this.#server.on('connection', (socket: Socket) => this.#onConnection(socket))
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.#server.off('listening', onListening)
        reject(error)
      }
      const onListening = (): void => {
        this.#server.off('error', onError)
        resolve()
      }
      this.#server.once('error', onError)
      this.#server.once('listening', onListening)
      this.#server.listen(this.#location.path)
    })
    if (process.platform !== 'win32') {
      await chmod(this.#location.path, 0o600)
    }
    this.#server.on('error', (error: Error) => {
      this.#logSocketError('server', error)
      void this.#closeInternal('socket_error')
    })
    this.#options.signal?.addEventListener('abort', this.#onParentAbort, { once: true })
    this.#options.logger.info(
      { event: 'acp.mcp_stdio.listening', socketType: localSocketType() },
      'MCP stdio host is listening'
    )
  }

  #onConnection(socket: Socket): void {
    if (this.#closed || this.#activeSocket !== undefined) {
      socket.destroy()
      this.#options.logger.warn(
        {
          event: 'acp.mcp_stdio.connection_rejected',
          reason: this.#closed ? 'closed' : 'extra'
        },
        'Rejected an extra local MCP stdio connection'
      )
      return
    }

    this.#activeSocket = socket
    this.#connectedAt = Date.now()
    const closed = Promise.withResolvers<void>()
    this.#socketClosed = closed.promise
    this.#channel = {
      input: this.#channelInput,
      output: socket,
      closed: closed.promise
    }
    socket.once('close', () => closed.resolve())
    socket.setNoDelay(true)
    socket.on('data', (chunk: Buffer) => this.#onData(chunk))
    socket.on('end', () => {
      if (!this.#closed) this.#channelInput.end()
    })
    socket.on('error', (error: Error) => this.#logSocketError('socket', error))
    socket.once('close', () => {
      if (this.#closed) return
      this.#options.logger.info(
        { event: 'acp.mcp_stdio.connection_closed', established: this.#established },
        'Local MCP stdio connection closed'
      )
      void this.#closeInternal('helper_closed').catch((error: unknown) => {
        this.#options.logger.error(
          {
            err: sanitizeLocalError(error, 'MCP stdio host cleanup failed'),
            event: 'acp.mcp_stdio.close_failed'
          },
          'MCP stdio host cleanup failed'
        )
      })
    })
    this.#handshakeTimer = setTimeout(() => {
      this.#handshakeTimer = undefined
      if (this.#established || this.#closed) return
      this.#failHandshake('handshake_timeout')
    }, this.#options.handshakeTimeoutMs)
    this.#handshakeTimer.unref?.()
    this.#options.logger.info(
      { event: 'acp.mcp_stdio.connection', socketType: localSocketType() },
      'Local MCP stdio helper connected'
    )
  }

  #onData(chunk: Buffer): void {
    if (this.#closed) return
    if (this.#established) {
      this.#writeInput(chunk)
      return
    }
    if (this.#handshakeParsed) {
      this.#queueBeforeReady(chunk)
      return
    }
    if (this.#handshakeBytes + chunk.length > MCP_STDIO_MAX_HANDSHAKE_BYTES) {
      this.#failHandshake('handshake_overflow')
      return
    }
    this.#handshakeBytes += chunk.length
    this.#handshakeBuffer =
      this.#handshakeBuffer.length === 0
        ? Buffer.from(chunk)
        : Buffer.concat([this.#handshakeBuffer, chunk])
    const newline = this.#handshakeBuffer.indexOf(NEWLINE_BYTE)
    if (newline < 0) return
    const line = Buffer.from(this.#handshakeBuffer.subarray(0, newline))
    const remainder = Buffer.from(this.#handshakeBuffer.subarray(newline + 1))
    this.#handshakeBuffer = Buffer.alloc(0)
    if (remainder.length > MCP_STDIO_MAX_PRE_READY_BYTES) {
      this.#handshakeParsed = true
      this.#failHandshake('pre_ready_overflow')
      return
    }
    this.#handshakeParsed = true
    void this.#completeHandshake(line, remainder)
  }

  async #completeHandshake(line: Buffer, remainder: Buffer): Promise<void> {
    const parsed = parseHandshake(line)
    if (!parsed.ok) {
      this.#failHandshake('malformed_handshake', parsed.cause)
      return
    }
    if (!tokenMatches(this.#token, parsed.token)) {
      this.#failHandshake('authentication_failed')
      return
    }
    const channel = this.#channel
    const socket = this.#activeSocket
    if (this.#closed || channel === undefined || socket === undefined) return

    try {
      await this.#options.onChannel(channel)
    } catch (error) {
      this.#failHandshake('channel_attach_failed', error)
      return
    }
    if (this.#closed || socket.destroyed || this.#activeSocket !== socket) return

    this.#clearHandshakeTimer()
    this.#established = true
    try {
      socket.write(MCP_STDIO_READY_FRAME)
    } catch (error) {
      this.#established = false
      this.#failHandshake('socket_error', error)
      return
    }
    this.#settleReady(true)
    this.#options.logger.info(
      {
        event: 'acp.mcp_stdio.ready',
        handshakeBytes: this.#handshakeBytes,
        durationMs: Date.now() - this.#connectedAt
      },
      'Local MCP stdio helper is ready'
    )
    this.#flushBeforeReady(remainder)
    this.#stopAccepting()
  }

  #writeInput(chunk: Buffer): void {
    if (chunk.length === 0 || this.#closed) return
    if (!this.#channelInput.write(chunk)) this.#activeSocket?.pause()
  }

  #queueBeforeReady(chunk: Buffer): void {
    if (this.#preReadyBytes + chunk.length > MCP_STDIO_MAX_PRE_READY_BYTES) {
      this.#failHandshake('pre_ready_overflow')
      return
    }
    this.#preReadyBytes += chunk.length
    this.#preReadyChunks.push(Buffer.from(chunk))
  }

  #flushBeforeReady(remainder: Buffer): void {
    if (remainder.length > 0) this.#writeInput(remainder)
    const chunks = this.#preReadyChunks
    this.#preReadyChunks = []
    this.#preReadyBytes = 0
    for (const chunk of chunks) this.#writeInput(chunk)
  }

  #failHandshake(reason: AcpMcpStdioFailureReason, cause?: unknown): void {
    if (this.#closed) return
    this.#failure ??= new AcpMcpStdioHostError(reason, cause === undefined ? undefined : { cause })
    this.#options.logger.warn(
      { event: 'acp.mcp_stdio.handshake_rejected', reason, handshakeBytes: this.#handshakeBytes },
      'Rejected the local MCP stdio helper handshake'
    )
    void this.#closeInternal('handshake_failed').catch((error: unknown) => {
      this.#options.logger.error(
        {
          err: sanitizeLocalError(error, 'MCP stdio host cleanup failed'),
          event: 'acp.mcp_stdio.close_failed'
        },
        'MCP stdio host cleanup failed'
      )
    })
  }

  #closeInternal(reason: CloseReason): Promise<void> {
    if (this.#closePromise !== undefined) return this.#closePromise
    this.#closed = true
    this.#clearHandshakeTimer()
    this.#options.signal?.removeEventListener('abort', this.#onParentAbort)
    this.#settleReady(false)
    this.#channelInput.end()
    this.#activeSocket?.destroy()
    this.#closePromise = this.#finishClose(reason)
    return this.#closePromise
  }

  async #finishClose(reason: CloseReason): Promise<void> {
    const socketClosed = this.#socketClosed
    this.#activeSocket?.destroy()
    if (socketClosed !== undefined) await socketClosed
    await this.#stopServer()
    await removeSocketLocation(this.#location, this.#options.logger)
    this.#options.logger.info(
      { event: 'acp.mcp_stdio.closed', reason, established: this.#established },
      'MCP stdio host closed'
    )
  }

  async #cleanupFailedStart(): Promise<void> {
    this.#closed = true
    this.#settleReady(false)
    this.#channelInput.end()
    await this.#stopServer()
    await removeSocketLocation(this.#location, this.#options.logger)
  }

  #stopAccepting(): void {
    void this.#stopServer()
  }

  #stopServer(): Promise<void> {
    if (this.#serverClosePromise !== undefined) return this.#serverClosePromise
    const deferred = Promise.withResolvers<void>()
    this.#serverClosePromise = deferred.promise
    this.#server.close((error) => {
      if (error !== undefined && errorCode(error) !== 'ERR_SERVER_NOT_RUNNING') {
        this.#options.logger.warn(
          { event: 'acp.mcp_stdio.server_close_failed', code: errorCode(error) },
          'Local MCP stdio server close failed'
        )
      }
      deferred.resolve()
    })
    return this.#serverClosePromise
  }

  #clearHandshakeTimer(): void {
    if (this.#handshakeTimer === undefined) return
    clearTimeout(this.#handshakeTimer)
    this.#handshakeTimer = undefined
  }

  #settleReady(value: boolean): void {
    if (this.#readySettled) return
    this.#readySettled = true
    this.#ready.resolve(value)
  }

  #logSocketError(scope: 'server' | 'socket', error: unknown): void {
    // Socket errors can embed the private per-run address; log only its safe code.
    this.#options.logger.warn(
      { event: 'acp.mcp_stdio.socket_error', scope, code: errorCode(error) },
      'Local MCP stdio socket failed'
    )
  }
}

function normalizeOptions(options: AcpMcpStdioHostOptions): NormalizedOptions {
  assertAbsolutePath(options.executablePath, 'executablePath')
  assertAbsolutePath(options.helperPath, 'helperPath')
  if (typeof options.onChannel !== 'function') {
    throw acpError(
      'ACP_MCP_UNSUPPORTED',
      new TypeError('MCP stdio host requires an onChannel callback')
    )
  }
  const timeout = options.handshakeTimeoutMs ?? MCP_STDIO_DEFAULT_HANDSHAKE_TIMEOUT_MS
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw acpError(
      'ACP_MCP_UNSUPPORTED',
      new TypeError('MCP stdio handshake timeout must be a positive finite number')
    )
  }
  return { ...options, handshakeTimeoutMs: Math.ceil(timeout) }
}

function assertAbsolutePath(value: string, label: string): void {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) {
    throw acpError(
      'ACP_MCP_UNSUPPORTED',
      new TypeError(`MCP stdio ${label} must be an absolute path without NUL bytes`)
    )
  }
}

async function prepareSocketLocation(): Promise<SocketLocation> {
  if (process.platform === 'win32') {
    return {
      path: `${WINDOWS_PIPE_PREFIX}writellm-mcp-${randomBytes(16).toString('hex')}`,
      directory: undefined,
      ownsDirectory: false
    }
  }

  const directory = await mkdtemp(join(tmpdir(), 'writellm-mcp-'))
  try {
    await chmod(directory, 0o700)
    const socketPath = join(directory, `mcp-${randomBytes(8).toString('hex')}.sock`)
    if (Buffer.byteLength(socketPath, 'utf8') > UNIX_SOCKET_PATH_LIMIT) {
      throw new Error('Local MCP stdio socket path exceeds the platform limit')
    }
    return { path: socketPath, directory, ownsDirectory: true }
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch((cleanupError: unknown) => {
      throw new AggregateError([error, cleanupError], 'MCP stdio socket preparation failed')
    })
    throw error
  }
}

async function removeSocketLocation(
  location: SocketLocation,
  logger: AcpTurnLogger | undefined
): Promise<void> {
  if (process.platform !== 'win32') {
    try {
      await rm(location.path, { force: true })
    } catch (error) {
      logger?.warn(
        { event: 'acp.mcp_stdio.socket_cleanup_failed', code: errorCode(error) },
        'Local MCP stdio socket cleanup failed'
      )
    }
  }
  if (location.directory !== undefined && location.ownsDirectory) {
    try {
      await rm(location.directory, { recursive: true, force: true })
    } catch (error) {
      logger?.warn(
        { event: 'acp.mcp_stdio.directory_cleanup_failed', code: errorCode(error) },
        'Local MCP stdio socket directory cleanup failed'
      )
    }
  }
}

function parseHandshake(line: Buffer): HandshakeParseResult {
  let value: unknown
  try {
    value = JSON.parse(line.toString('utf8'))
  } catch (error) {
    // Parse errors can quote handshake text, including the capability token.
    return { ok: false, cause: error }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, cause: new TypeError('MCP stdio handshake must be an object') }
  }
  const record = value as Record<string, unknown>
  if (record.version !== MCP_STDIO_HANDSHAKE_VERSION) {
    return { ok: false, cause: new TypeError('MCP stdio handshake version mismatch') }
  }
  const token = record.token
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > MCP_STDIO_MAX_TOKEN_LENGTH
  ) {
    return { ok: false, cause: new TypeError('MCP stdio handshake token is invalid') }
  }
  return { ok: true, token }
}

function tokenMatches(expected: string, provided: string): boolean {
  const expectedBytes = Buffer.from(expected, 'utf8')
  const providedBytes = Buffer.from(provided, 'utf8')
  if (providedBytes.length !== expectedBytes.length) {
    timingSafeEqual(expectedBytes, expectedBytes)
    return false
  }
  return timingSafeEqual(expectedBytes, providedBytes)
}

function localSocketType(): 'unix_socket' | 'named_pipe' {
  return process.platform === 'win32' ? 'named_pipe' : 'unix_socket'
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && /^[A-Z0-9_]+$/u.test(code) ? code : undefined
}

/** Retains only a safe operation label and an optional errno code. */
function sanitizeLocalError(error: unknown, message: string): Error {
  const safe = new Error(message)
  const code = errorCode(error)
  if (code !== undefined) Object.assign(safe, { code })
  return safe
}
