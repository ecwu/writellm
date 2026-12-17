import { createConnection, type Socket } from 'node:net'
import { isAbsolute } from 'node:path'

/**
 * Request-scoped ACP stdio MCP byte forwarder.
 *
 * This entry point has no project, tool, database, filesystem, or shell logic.
 * It authenticates to the Main-owned local socket, waits for an explicit ready
 * frame, then forwards bytes between process stdin/stdout and that socket.
 * Keep the fixed environment names and handshake shape in sync with
 * `mcp-stdio-host.ts`.
 */

const MCP_STDIO_SOCKET_ENV = 'WRITELLM_MCP_STDIO_SOCKET'
const MCP_STDIO_TOKEN_ENV = 'WRITELLM_MCP_STDIO_TOKEN'

const HANDSHAKE_VERSION = 1
const MAX_READY_FRAME_BYTES = 1024
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000
const UNIX_SOCKET_PATH_LIMIT = 100
const WINDOWS_PIPE_PREFIX = '\\\\.\\pipe\\'
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/u
const NEWLINE_BYTE = 0x0a

export type McpStdioEntryConfigErrorReason =
  | 'missing_socket'
  | 'invalid_socket'
  | 'missing_token'
  | 'invalid_token'

export class McpStdioEntryConfigError extends Error {
  readonly reason: McpStdioEntryConfigErrorReason

  constructor(reason: McpStdioEntryConfigErrorReason) {
    super(CONFIG_MESSAGES[reason])
    this.name = 'McpStdioEntryConfigError'
    this.reason = reason
  }
}

const CONFIG_MESSAGES: Record<McpStdioEntryConfigErrorReason, string> = {
  missing_socket: 'The MCP stdio socket address is missing.',
  invalid_socket: 'The MCP stdio socket address is invalid.',
  missing_token: 'The MCP stdio capability token is missing.',
  invalid_token: 'The MCP stdio capability token is invalid.'
}

export type McpStdioEntryFailureReason =
  | 'connect_failed'
  | 'handshake_timeout'
  | 'handshake_rejected'
  | 'handshake_overflow'
  | 'connection_closed'
  | 'socket_error'
  | 'stdin_error'
  | 'stdout_error'

export class McpStdioEntryError extends Error {
  readonly reason: McpStdioEntryFailureReason

  constructor(reason: McpStdioEntryFailureReason, options?: ErrorOptions) {
    super(FAILURE_MESSAGES[reason], options)
    this.name = 'McpStdioEntryError'
    this.reason = reason
  }
}

const FAILURE_MESSAGES: Record<McpStdioEntryFailureReason, string> = {
  connect_failed: 'The MCP stdio socket could not be reached.',
  handshake_timeout: 'The MCP stdio handshake timed out.',
  handshake_rejected: 'The MCP stdio handshake was rejected.',
  handshake_overflow: 'The MCP stdio handshake exceeded its size limit.',
  connection_closed: 'The MCP stdio socket closed before readiness.',
  socket_error: 'The MCP stdio socket failed.',
  stdin_error: 'The MCP stdio input stream failed.',
  stdout_error: 'The MCP stdio output stream failed.'
}

export interface McpStdioEntryConfig {
  readonly socketPath: string
  readonly token: string
}

export interface McpStdioEntryStreams {
  readonly stdin: NodeJS.ReadableStream
  readonly stdout: NodeJS.WritableStream
  readonly stderr: NodeJS.WritableStream
}

export interface McpStdioEntryOptions {
  readonly streams?: Partial<McpStdioEntryStreams>
  readonly handshakeTimeoutMs?: number
}

/**
 * Validates only the fixed helper environment contract. No other environment
 * value is read, and no value is included in a thrown message.
 */
export function readMcpStdioEntryConfig(env: NodeJS.ProcessEnv): McpStdioEntryConfig {
  const socketPath = env[MCP_STDIO_SOCKET_ENV]
  if (socketPath === undefined || socketPath.length === 0 || socketPath.includes('\0')) {
    throw new McpStdioEntryConfigError(
      socketPath === undefined ? 'missing_socket' : 'invalid_socket'
    )
  }
  if (process.platform === 'win32') {
    if (
      !socketPath.startsWith(WINDOWS_PIPE_PREFIX) ||
      socketPath.length === WINDOWS_PIPE_PREFIX.length
    ) {
      throw new McpStdioEntryConfigError('invalid_socket')
    }
  } else if (
    !isAbsolute(socketPath) ||
    Buffer.byteLength(socketPath, 'utf8') > UNIX_SOCKET_PATH_LIMIT
  ) {
    throw new McpStdioEntryConfigError('invalid_socket')
  }

  const token = env[MCP_STDIO_TOKEN_ENV]
  if (token === undefined) throw new McpStdioEntryConfigError('missing_token')
  if (!TOKEN_PATTERN.test(token)) throw new McpStdioEntryConfigError('invalid_token')
  return { socketPath, token }
}

/**
 * Runs the helper contract against the supplied streams and returns a process
 * exit code. Diagnostics are fixed reasons on stderr; stdout stays protocol-only.
 */
export async function runMcpStdioEntry(
  env: NodeJS.ProcessEnv = process.env,
  options: McpStdioEntryOptions = {}
): Promise<number> {
  const streams: McpStdioEntryStreams = {
    stdin: options.streams?.stdin ?? process.stdin,
    stdout: options.streams?.stdout ?? process.stdout,
    stderr: options.streams?.stderr ?? process.stderr
  }

  let config: McpStdioEntryConfig
  try {
    config = readMcpStdioEntryConfig(env)
  } catch (error) {
    const reason = error instanceof McpStdioEntryConfigError ? error.reason : 'invalid_socket'
    writeDiagnostic(streams.stderr, reason)
    streams.stdin.pause()
    return 1
  }

  try {
    await forwardMcpStdio(config, streams, options.handshakeTimeoutMs)
    return 0
  } catch (error) {
    const reason = error instanceof McpStdioEntryError ? error.reason : 'socket_error'
    writeDiagnostic(streams.stderr, reason)
    streams.stdin.pause()
    return 1
  }
}

async function forwardMcpStdio(
  config: McpStdioEntryConfig,
  streams: McpStdioEntryStreams,
  handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS
): Promise<void> {
  if (!Number.isFinite(handshakeTimeoutMs) || handshakeTimeoutMs <= 0) {
    throw new McpStdioEntryError('handshake_timeout')
  }

  const socket = createConnection({ path: config.socketPath })
  let remainder: Buffer
  try {
    remainder = await waitForReady(socket, config.token, Math.ceil(handshakeTimeoutMs))
  } catch (error) {
    socket.destroy()
    throw error
  }

  await pipeUntilClosed(socket, streams.stdin, streams.stdout, remainder)
}

function waitForReady(socket: Socket, token: string, timeoutMs: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    let settled = false
    let buffer = Buffer.alloc(0)
    let timer: NodeJS.Timeout | undefined

    const finish = (error?: McpStdioEntryError, remainder = Buffer.alloc(0)): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      socket.off('connect', onConnect)
      socket.off('data', onData)
      socket.off('error', onError)
      socket.off('close', onClose)
      if (error !== undefined) reject(error)
      else resolve(remainder)
    }
    const onConnect = (): void => {
      socket.write(`${JSON.stringify({ version: HANDSHAKE_VERSION, token })}\n`)
    }
    const onData = (chunk: Buffer): void => {
      if (buffer.length + chunk.length > MAX_READY_FRAME_BYTES) {
        finish(new McpStdioEntryError('handshake_overflow'))
        return
      }
      buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk])
      const newline = buffer.indexOf(NEWLINE_BYTE)
      if (newline < 0) return
      const line = buffer.subarray(0, newline).toString('utf8')
      const leftover = Buffer.from(buffer.subarray(newline + 1))
      let frame: unknown
      try {
        frame = JSON.parse(line)
      } catch (error) {
        // Parse errors can quote handshake text; the cause is never logged.
        finish(new McpStdioEntryError('handshake_rejected', { cause: error }))
        return
      }
      if (
        typeof frame !== 'object' ||
        frame === null ||
        Array.isArray(frame) ||
        (frame as { ok?: unknown }).ok !== true
      ) {
        finish(new McpStdioEntryError('handshake_rejected'))
        return
      }
      finish(undefined, leftover)
    }
    const onError = (error: Error): void => {
      finish(new McpStdioEntryError('connect_failed', { cause: error }))
    }
    const onClose = (): void => {
      finish(new McpStdioEntryError('connection_closed'))
    }

    socket.once('connect', onConnect)
    socket.on('data', onData)
    socket.once('error', onError)
    socket.once('close', onClose)
    timer = setTimeout(() => {
      finish(new McpStdioEntryError('handshake_timeout'))
    }, timeoutMs)
    timer.unref?.()
  })
}

async function pipeUntilClosed(
  socket: Socket,
  stdin: NodeJS.ReadableStream,
  stdout: NodeJS.WritableStream,
  remainder: Buffer
): Promise<void> {
  const completion = Promise.withResolvers<void>()
  let settled = false
  let stdoutEnded = false

  const endStdout = (): void => {
    if (stdoutEnded) return
    stdoutEnded = true
    stdout.end()
  }
  const finish = (error?: McpStdioEntryError): void => {
    if (settled) return
    settled = true
    stdin.off('end', onStdinEnd)
    stdin.off('close', onStdinEnd)
    stdin.off('error', onStdinError)
    stdout.off('error', onStdoutError)
    socket.off('error', onSocketError)
    socket.off('end', onSocketEnd)
    socket.off('close', onSocketClose)
    stdin.unpipe(socket)
    socket.unpipe(stdout)
    if (!socket.destroyed) socket.destroy()
    stdin.pause()
    endStdout()
    if (error !== undefined) completion.reject(error)
    else completion.resolve()
  }
  const onStdinEnd = (): void => {
    if (!socket.destroyed) socket.end()
  }
  const onStdinError = (error: Error): void => {
    finish(new McpStdioEntryError('stdin_error', { cause: error }))
  }
  const onStdoutError = (error: Error): void => {
    finish(new McpStdioEntryError('stdout_error', { cause: error }))
  }
  const onSocketError = (error: Error): void => {
    finish(new McpStdioEntryError('socket_error', { cause: error }))
  }
  const onSocketEnd = (): void => {
    endStdout()
  }
  const onSocketClose = (): void => {
    finish()
  }

  stdin.once('end', onStdinEnd)
  stdin.once('close', onStdinEnd)
  stdin.once('error', onStdinError)
  stdout.once('error', onStdoutError)
  socket.once('error', onSocketError)
  socket.once('end', onSocketEnd)
  socket.once('close', onSocketClose)

  if (remainder.length > 0) stdout.write(remainder)
  stdin.pipe(socket, { end: false })
  socket.pipe(stdout, { end: false })
  socket.resume()

  await completion.promise
}

function writeDiagnostic(stderr: NodeJS.WritableStream, reason: string): void {
  stderr.write(`writellm mcp stdio helper: ${reason}\n`)
}

function isDirectEntryPoint(): boolean {
  return (
    typeof require === 'function' &&
    typeof module === 'object' &&
    module !== null &&
    require.main === module
  )
}

if (isDirectEntryPoint()) {
  void runMcpStdioEntry().then(
    (code) => {
      process.exitCode = code
    },
    (error: unknown) => {
      process.exitCode = 1
      writeDiagnostic(
        process.stderr,
        error instanceof McpStdioEntryError ? error.reason : 'socket_error'
      )
    }
  )
}
