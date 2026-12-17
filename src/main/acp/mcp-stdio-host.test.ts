import { stat } from 'node:fs/promises'
import { connect, type Socket } from 'node:net'
import { dirname, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  McpStdioEntryConfigError,
  readMcpStdioEntryConfig,
  runMcpStdioEntry
} from './mcp-stdio-entry'
import {
  MCP_STDIO_MAX_HANDSHAKE_BYTES,
  MCP_STDIO_READY_FRAME,
  MCP_STDIO_SOCKET_ENV,
  MCP_STDIO_TOKEN_ENV,
  createAcpMcpStdioHost,
  type AcpMcpStdioChannel,
  type AcpMcpStdioDeclaration,
  type AcpMcpStdioHost,
  type AcpMcpStdioHostOptions
} from './mcp-stdio-host'
import type { AcpTurnLogger } from './types'

const HELPER_PATH = resolve('out/main/mcp-stdio-entry.js')

type TestLogger = {
  info: ReturnType<typeof vi.fn>
  warn: ReturnType<typeof vi.fn>
  error: ReturnType<typeof vi.fn>
}

const createdHosts: AcpMcpStdioHost[] = []
const openSockets: Socket[] = []

function createLogger(): TestLogger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}

function loggedValues(logger: TestLogger): string {
  return inspect(
    [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls],
    { depth: 8, maxArrayLength: 100, maxStringLength: 10_000 }
  )
}

async function createTestHost(overrides: Partial<AcpMcpStdioHostOptions> = {}): Promise<{
  host: AcpMcpStdioHost
  logger: TestLogger
  channels: AcpMcpStdioChannel[]
}> {
  const logger = createLogger()
  const channels: AcpMcpStdioChannel[] = []
  const host = await createAcpMcpStdioHost({
    executablePath: process.execPath,
    helperPath: HELPER_PATH,
    ...overrides,
    logger: logger as unknown as AcpTurnLogger,
    onChannel: async (channel) => {
      channels.push(channel)
      await overrides.onChannel?.(channel)
    }
  })
  createdHosts.push(host)
  return { host, logger, channels }
}

function socketPathOf(declaration: AcpMcpStdioDeclaration): string {
  const variable = declaration.env.find((entry) => entry.name === MCP_STDIO_SOCKET_ENV)
  if (variable === undefined) throw new Error('Missing socket declaration')
  return variable.value
}

function tokenOf(declaration: AcpMcpStdioDeclaration): string {
  const variable = declaration.env.find((entry) => entry.name === MCP_STDIO_TOKEN_ENV)
  if (variable === undefined) throw new Error('Missing token declaration')
  return variable.value
}

function environmentFrom(declaration: AcpMcpStdioDeclaration): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const variable of declaration.env) env[variable.name] = variable.value
  return env
}

function handshakeLine(token: string, version = 1): string {
  return `${JSON.stringify({ version, token })}\n`
}

function openSocketResult(
  path: string
): Promise<{ socket: Socket; error?: undefined } | { socket?: undefined; error: Error }> {
  return new Promise((resolvePromise) => {
    const socket = connect({ path })
    socket.once('connect', () => {
      socket.on('error', () => {})
      openSockets.push(socket)
      resolvePromise({ socket })
    })
    socket.once('error', (error: Error) => {
      socket.destroy()
      resolvePromise({ error })
    })
  })
}

async function openSocket(path: string): Promise<Socket> {
  const result = await openSocketResult(path)
  if (result.socket === undefined) throw result.error
  return result.socket
}

function collectText(socket: Socket): () => string {
  let text = ''
  socket.on('data', (chunk: Buffer) => {
    text += chunk.toString('utf8')
  })
  return () => text
}

function waitForClose(socket: Socket): Promise<void> {
  if (socket.destroyed) return Promise.resolve()
  return new Promise((resolvePromise) => {
    socket.once('close', () => resolvePromise())
  })
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 5))
  }
}

function hasEvent(logger: TestLogger, event: string): boolean {
  return [...logger.info.mock.calls, ...logger.warn.mock.calls, ...logger.error.mock.calls].some(
    (call) => (call[0] as { event?: string } | undefined)?.event === event
  )
}

function configError(env: NodeJS.ProcessEnv): McpStdioEntryConfigError {
  try {
    readMcpStdioEntryConfig(env)
  } catch (error) {
    if (error instanceof McpStdioEntryConfigError) return error
    throw error
  }
  throw new Error('Expected the helper environment to be rejected')
}

afterEach(async () => {
  for (const socket of openSockets) socket.destroy()
  openSockets.length = 0
  for (const host of createdHosts) await host.close()
  createdHosts.length = 0
  vi.restoreAllMocks()
})

describe('ACP MCP stdio host', () => {
  it('declares the bundled helper with only fixed run-as-node and capability environment', async () => {
    const { host } = await createTestHost()
    const declaration = host.declaration

    expect(declaration.name).toBe('writellm')
    expect(declaration.command).toBe(process.execPath)
    expect(declaration.args).toEqual([HELPER_PATH])
    expect(declaration.env.map((entry) => entry.name)).toEqual([
      'ELECTRON_RUN_AS_NODE',
      'WRITELLM_MCP_STDIO_SOCKET',
      'WRITELLM_MCP_STDIO_TOKEN'
    ])
    expect(declaration.env[0]).toEqual({ name: 'ELECTRON_RUN_AS_NODE', value: '1' })
    expect(tokenOf(declaration)).toMatch(/^[A-Za-z0-9_-]{43}$/u)
    expect(socketPathOf(declaration)).not.toBe(tokenOf(declaration))

    const second = await createTestHost()
    expect(tokenOf(second.host.declaration)).not.toBe(tokenOf(declaration))
    expect(socketPathOf(second.host.declaration)).not.toBe(socketPathOf(declaration))
  })

  it('rejects non-absolute executable or helper paths before listening', async () => {
    const logger = createLogger() as unknown as AcpTurnLogger
    const base = {
      executablePath: process.execPath,
      helperPath: HELPER_PATH,
      logger,
      onChannel: () => {}
    }

    await expect(
      createAcpMcpStdioHost({ ...base, executablePath: 'relative/executable' })
    ).rejects.toMatchObject({ code: 'ACP_MCP_UNSUPPORTED' })
    await expect(
      createAcpMcpStdioHost({ ...base, helperPath: 'relative/helper.js' })
    ).rejects.toMatchObject({ code: 'ACP_MCP_UNSUPPORTED' })
  })

  it('creates an owner-only socket and removes it on idempotent close', async () => {
    const { host } = await createTestHost()
    const socketPath = socketPathOf(host.declaration)

    if (process.platform !== 'win32') {
      const socketInfo = await stat(socketPath)
      expect(socketInfo.mode & 0o777).toBe(0o600)
      const directoryInfo = await stat(dirname(socketPath))
      expect(directoryInfo.mode & 0o777).toBe(0o700)
    }

    await host.close()
    await host.close()
    await expect(host.ready).resolves.toBe(false)

    const late = await openSocketResult(socketPath)
    expect(late.socket).toBeUndefined()
    if (process.platform !== 'win32') {
      await expect(stat(socketPath)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(stat(dirname(socketPath))).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('only reports ready after the parent attaches the channel', async () => {
    const attached = Promise.withResolvers<void>()
    const { host, channels } = await createTestHost({
      onChannel: async () => {
        await attached.promise
      }
    })
    const socket = await openSocket(socketPathOf(host.declaration))
    const text = collectText(socket)

    socket.write(handshakeLine(tokenOf(host.declaration)))
    await waitFor(() => channels.length === 1, 'parent channel attachment')
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50))
    expect(text()).toBe('')

    attached.resolve()
    await waitFor(() => text().includes('\n'), 'ready frame')
    expect(text()).toBe(MCP_STDIO_READY_FRAME)
    await expect(host.ready).resolves.toBe(true)
  })

  it('forwards bytes in both directions after readiness', async () => {
    const { host, channels } = await createTestHost()
    const socket = await openSocket(socketPathOf(host.declaration))
    const text = collectText(socket)

    socket.write(handshakeLine(tokenOf(host.declaration)))
    await waitFor(() => text() === MCP_STDIO_READY_FRAME, 'ready frame')

    const channel = channels[0]
    if (channel === undefined) throw new Error('Expected a ready channel')
    const received: Buffer[] = []
    channel.input.on('data', (chunk: Buffer) => {
      received.push(Buffer.from(chunk))
    })

    socket.write('{"jsonrpc":"2.0","id":1,"method":"initialize"}\n')
    await waitFor(
      () =>
        Buffer.concat(received).toString('utf8') ===
        '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n',
      'forwarded client bytes'
    )

    channel.output.write('{"jsonrpc":"2.0","id":1,"result":{}}\n')
    await waitFor(
      () => text() === `${MCP_STDIO_READY_FRAME}{"jsonrpc":"2.0","id":1,"result":{}}\n`,
      'forwarded server bytes'
    )

    socket.destroy()
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20))
    expect(host.closed).toBe(false)
    await host.close()
    await expect(channel.closed).resolves.toBeUndefined()
  })

  it('accepts a fragmented handshake and preserves bytes that follow it', async () => {
    const { host, channels } = await createTestHost()
    const socket = await openSocket(socketPathOf(host.declaration))
    const text = collectText(socket)
    const line = handshakeLine(tokenOf(host.declaration))

    socket.write(line.slice(0, 12))
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 10))
    socket.write(`${line.slice(12)}first-request\n`)
    await waitFor(() => text() === MCP_STDIO_READY_FRAME, 'ready frame')

    const channel = channels[0]
    if (channel === undefined) throw new Error('Expected a ready channel')
    const received: Buffer[] = []
    channel.input.on('data', (chunk: Buffer) => {
      received.push(Buffer.from(chunk))
    })

    await waitFor(
      () => Buffer.concat(received).toString('utf8') === 'first-request\n',
      'bytes after the handshake'
    )
  })

  it.each([
    {
      name: 'malformed JSON',
      payload: Buffer.from('{"version":1,"token":\n'),
      reason: 'malformed_handshake'
    },
    {
      name: 'an unsupported handshake version',
      payload: Buffer.from(`${JSON.stringify({ version: 2, token: 'A'.repeat(43) })}\n`),
      reason: 'malformed_handshake'
    },
    {
      name: 'a wrong capability token',
      payload: Buffer.from(handshakeLine('A'.repeat(43))),
      reason: 'authentication_failed'
    },
    {
      name: 'an oversized handshake',
      payload: Buffer.alloc(MCP_STDIO_MAX_HANDSHAKE_BYTES + 1, 0x61),
      reason: 'handshake_overflow'
    }
  ])('rejects $name without attaching a channel', async ({ payload, reason }) => {
    const { host, logger, channels } = await createTestHost()
    const socketPath = socketPathOf(host.declaration)
    const token = tokenOf(host.declaration)
    const socket = await openSocket(socketPath)
    const text = collectText(socket)

    socket.write(payload)
    await waitForClose(socket)
    await waitFor(() => host.closed, 'host close after rejection')

    await expect(host.ready).resolves.toBe(false)
    expect(host.failure?.reason).toBe(reason)
    expect(channels).toHaveLength(0)
    expect(text()).toBe('')

    const logged = loggedValues(logger)
    expect(logged).toContain(reason)
    expect(logged).not.toContain(token)
    expect(logged).not.toContain(socketPath)
  })

  it('times out a connection that never authenticates', async () => {
    const { host, logger } = await createTestHost({ handshakeTimeoutMs: 60 })
    const socket = await openSocket(socketPathOf(host.declaration))

    await waitForClose(socket)
    await waitFor(() => host.closed, 'host close after handshake timeout')

    await expect(host.ready).resolves.toBe(false)
    expect(host.failure?.reason).toBe('handshake_timeout')
    expect(loggedValues(logger)).toContain('handshake_timeout')
  })

  it('fails closed when the parent channel attachment throws', async () => {
    const attachmentError = new Error('attachment failed')
    const { host, logger } = await createTestHost({
      onChannel: () => {
        throw attachmentError
      }
    })
    const socket = await openSocket(socketPathOf(host.declaration))
    const text = collectText(socket)

    socket.write(handshakeLine(tokenOf(host.declaration)))
    await waitForClose(socket)
    await waitFor(() => host.closed, 'host close after attachment failure')

    await expect(host.ready).resolves.toBe(false)
    expect(host.failure?.reason).toBe('channel_attach_failed')
    expect(host.failure?.cause).toBe(attachmentError)
    expect(text()).toBe('')
    expect(loggedValues(logger)).toContain('channel_attach_failed')
  })

  it('rejects an extra connection while the first helper is authenticating', async () => {
    const { host, logger, channels } = await createTestHost()
    const socketPath = socketPathOf(host.declaration)
    const first = await openSocket(socketPath)
    await waitFor(() => hasEvent(logger, 'acp.mcp_stdio.connection'), 'first connection')

    const second = await openSocket(socketPath)
    await waitForClose(second)
    expect(host.closed).toBe(false)

    const text = collectText(first)
    first.write(handshakeLine(tokenOf(host.declaration)))
    await waitFor(() => text() === MCP_STDIO_READY_FRAME, 'first helper ready')
    await expect(host.ready).resolves.toBe(true)
    expect(channels).toHaveLength(1)
    expect(loggedValues(logger)).toContain('acp.mcp_stdio.connection_rejected')
  })

  it('stops accepting connections after the helper is ready', async () => {
    const { host } = await createTestHost()
    const socketPath = socketPathOf(host.declaration)
    const first = await openSocket(socketPath)
    const text = collectText(first)

    first.write(handshakeLine(tokenOf(host.declaration)))
    await waitFor(() => text() === MCP_STDIO_READY_FRAME, 'ready frame')

    const late = await openSocketResult(socketPath)
    if (late.socket !== undefined) await waitForClose(late.socket)
    else expect(late.error).toBeInstanceOf(Error)
  })

  it('aborts the host, removes the socket, and rejects later connections', async () => {
    const controller = new AbortController()
    const { host } = await createTestHost({ signal: controller.signal })
    const socketPath = socketPathOf(host.declaration)

    controller.abort()
    await waitFor(() => host.closed, 'host close after abort')
    await host.close()
    await expect(host.ready).resolves.toBe(false)

    const late = await openSocketResult(socketPath)
    expect(late.socket).toBeUndefined()
    if (process.platform !== 'win32') {
      await expect(stat(socketPath)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('keeps the capability token and socket address out of logs', async () => {
    const { host, logger } = await createTestHost()
    const socketPath = socketPathOf(host.declaration)
    const token = tokenOf(host.declaration)
    const socket = await openSocket(socketPath)
    const text = collectText(socket)

    socket.write(handshakeLine(token))
    await waitFor(() => text() === MCP_STDIO_READY_FRAME, 'ready frame')
    await host.close()

    const logged = loggedValues(logger)
    expect(logged).not.toContain(token)
    expect(logged).not.toContain(socketPath)
  })
})

describe('ACP MCP stdio helper contract', () => {
  it('accepts the host declaration environment and rejects invalid fixed values', async () => {
    const { host } = await createTestHost()
    const declaration = host.declaration
    const env = environmentFrom(declaration)
    const socketPath = socketPathOf(declaration)

    expect(readMcpStdioEntryConfig(env)).toEqual({
      socketPath,
      token: tokenOf(declaration)
    })

    expect(configError({}).reason).toBe('missing_socket')
    expect(configError({ [MCP_STDIO_SOCKET_ENV]: 'relative.sock' }).reason).toBe('invalid_socket')
    expect(configError({ [MCP_STDIO_SOCKET_ENV]: socketPath }).reason).toBe('missing_token')
    expect(
      configError({
        [MCP_STDIO_SOCKET_ENV]: socketPath,
        [MCP_STDIO_TOKEN_ENV]: 'too-short'
      }).reason
    ).toBe('invalid_token')
  })

  it('authenticates and pipes protocol bytes without adding stdout output', async () => {
    const { host, channels } = await createTestHost()
    const env = environmentFrom(host.declaration)
    const input = new PassThrough()
    const output = new PassThrough()
    const errorOutput = new PassThrough()
    let stdout = ''
    let stderr = ''
    output.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    errorOutput.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    const run = runMcpStdioEntry(env, {
      streams: { stdin: input, stdout: output, stderr: errorOutput },
      handshakeTimeoutMs: 2_000
    })
    await expect(host.ready).resolves.toBe(true)
    const channel = channels[0]
    if (channel === undefined) throw new Error('Expected a ready channel')
    expect(stdout).toBe('')

    const received: Buffer[] = []
    channel.input.on('data', (chunk: Buffer) => {
      received.push(Buffer.from(chunk))
    })

    input.write('client-to-server\n')
    await waitFor(
      () => Buffer.concat(received).toString('utf8') === 'client-to-server\n',
      'client bytes'
    )

    channel.output.write('server-to-client\n')
    await waitFor(() => stdout === 'server-to-client\n', 'server bytes')
    expect(stderr).toBe('')

    input.end()
    await host.close()
    await expect(run).resolves.toBe(0)
    expect(stdout).toBe('server-to-client\n')
    expect(stderr).toBe('')
  })

  it('holds forwarded stdin until the host confirms readiness', async () => {
    const attached = Promise.withResolvers<void>()
    const { host, channels } = await createTestHost({
      onChannel: async () => {
        await attached.promise
      }
    })
    const env = environmentFrom(host.declaration)
    const input = new PassThrough()
    const output = new PassThrough()
    const errorOutput = new PassThrough()
    let stdout = ''
    let stderr = ''
    output.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    errorOutput.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    const run = runMcpStdioEntry(env, {
      streams: { stdin: input, stdout: output, stderr: errorOutput },
      handshakeTimeoutMs: 2_000
    })
    await waitFor(() => channels.length === 1, 'helper attachment')
    const channel = channels[0]
    if (channel === undefined) throw new Error('Expected a ready channel')
    const received: Buffer[] = []
    channel.input.on('data', (chunk: Buffer) => {
      received.push(Buffer.from(chunk))
    })

    input.write('buffered-request\n')
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 40))
    expect(stdout).toBe('')
    expect(Buffer.concat(received)).toHaveLength(0)

    attached.resolve()
    await waitFor(
      () => Buffer.concat(received).toString('utf8') === 'buffered-request\n',
      'buffered request forwarding'
    )
    expect(stderr).toBe('')

    input.end()
    await host.close()
    await expect(run).resolves.toBe(0)
  })

  it('fails without stdout protocol output when the handshake is rejected', async () => {
    const { host } = await createTestHost()
    const socketPath = socketPathOf(host.declaration)
    const env = {
      ...environmentFrom(host.declaration),
      [MCP_STDIO_TOKEN_ENV]: 'A'.repeat(43)
    }
    const input = new PassThrough()
    const output = new PassThrough()
    const errorOutput = new PassThrough()
    let stdout = ''
    let stderr = ''
    output.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    errorOutput.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    const code = await runMcpStdioEntry(env, {
      streams: { stdin: input, stdout: output, stderr: errorOutput },
      handshakeTimeoutMs: 1_000
    })

    expect(code).toBe(1)
    expect(stdout).toBe('')
    expect(stderr).toMatch(/^writellm mcp stdio helper: (connect_failed|connection_closed)\n$/u)
    expect(stderr).not.toContain('A'.repeat(43))
    expect(stderr).not.toContain(socketPath)
  })

  it('reports an invalid environment without touching the network', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const errorOutput = new PassThrough()
    let stdout = ''
    let stderr = ''
    output.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    errorOutput.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    const code = await runMcpStdioEntry(
      {},
      { streams: { stdin: input, stdout: output, stderr: errorOutput } }
    )

    expect(code).toBe(1)
    expect(stdout).toBe('')
    expect(stderr).toBe('writellm mcp stdio helper: missing_socket\n')
  })
})
