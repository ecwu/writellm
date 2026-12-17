#!/usr/bin/env node
import { spawn } from 'node:child_process'

/**
 * Deterministic OpenCode-shaped ACP agent for desktop presentation tests.
 *
 * It never contacts a provider or a real project. Main launches this executable
 * from PATH, creates an isolated working directory, and declares the bundled
 * stdio MCP helper during session setup. This process spawns that helper, speaks
 * ordinary newline-delimited MCP over its stdio, and reports deterministic
 * native tool activity back over ACP `session/update` notifications.
 */

const MCP_PROTOCOL_VERSION = '2025-06-18'
const TOOL_PREFIX = 'writellm_'
const FINAL_LINE = 'ACP_PRESENTATION_FINAL_LINE_7F9C2A'
const EARLY_STAGE =
  'I’ll inspect the current writing context before checking the remaining sections.'
const MIDDLE_STAGE = 'The first reads are complete. I’m checking the remaining context now.'
const INTERNAL_THOUGHT = 'ACP_INTERNAL_THOUGHT_NOT_ASSISTANT_TEXT'
const NARRATIVE_PROMPT = 'Run the deterministic ACP stage narrative proposal flow.'
const TOOL_ONLY_PROMPT = 'Run the deterministic ACP tool-only proposal flow.'
const MCP_REQUEST_TIMEOUT_MS = 20_000
const FINAL_NOTIFICATION_SETTLE_MS = 150

const MODE_VALUES = Object.freeze([
  { value: 'writellm-plan', name: 'WriteLLM Plan', description: 'Read-only WriteLLM profile.' },
  { value: 'writellm-write', name: 'WriteLLM Write', description: 'Reviewed WriteLLM profile.' }
])

const MODEL_VALUES = Object.freeze([
  {
    value: 'fake/opencode-default',
    name: 'Fake OpenCode Default',
    description: 'Deterministic default model.'
  },
  {
    value: 'fake/opencode-model',
    name: 'Fake OpenCode Model',
    description: 'Deterministic selectable model.'
  },
  {
    value: 'fake/opencode-fast',
    name: 'Fake OpenCode Fast',
    description: 'Deterministic fast model.'
  }
])

const EFFORT_VALUES = Object.freeze([
  { value: 'low', name: 'Low', description: 'Low reasoning effort.' },
  { value: 'medium', name: 'Medium', description: 'Medium reasoning effort.' },
  { value: 'high', name: 'High', description: 'High reasoning effort.' }
])

const REQUIRED_TOOLS = Object.freeze([
  'get_writing_context',
  'read_outline',
  'read_section',
  'search_manuscript',
  'read_writing_skill'
])

const sessions = new Map()
const pendingRequestIds = new Set()
let nextSessionNumber = 1
let shuttingDown = false
let inputBuffer = ''

process.stdin.setEncoding('utf8')
process.stdin.on('data', onInput)
process.stdin.on('end', () => shutdown(0))
process.stdin.on('error', (error) => {
  void error
  shutdown(1)
})
process.stdout.on('error', (error) => {
  void error
  shutdown(1)
})
process.on('SIGTERM', () => shutdown(0))
process.on('SIGINT', () => shutdown(0))
process.on('uncaughtException', () => shutdown(1))
process.on('unhandledRejection', () => shutdown(1))

function onInput(chunk) {
  inputBuffer += chunk
  let newline = inputBuffer.indexOf('\n')
  while (newline >= 0) {
    const line = inputBuffer.slice(0, newline).trim()
    inputBuffer = inputBuffer.slice(newline + 1)
    if (line.length > 0) {
      let message
      try {
        message = JSON.parse(line)
      } catch (error) {
        void error
        message = undefined
      }
      if (message !== undefined) handleMessage(message)
    }
    newline = inputBuffer.indexOf('\n')
  }
}

function handleMessage(message) {
  if (message === null || typeof message !== 'object') return
  if (typeof message.method !== 'string') return
  if (Object.hasOwn(message, 'id')) {
    void handleRequest(message.id, message.method, message.params)
    return
  }
  handleNotification(message.method, message.params)
}

async function handleRequest(id, method, params) {
  if (pendingRequestIds.has(id)) {
    writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code: -32600, message: 'Duplicate request id' }
    })
    return
  }
  pendingRequestIds.add(id)
  try {
    const result = await dispatchRequest(method, params)
    writeMessage({ jsonrpc: '2.0', id, result: result ?? null })
  } catch (error) {
    writeMessage({
      jsonrpc: '2.0',
      id,
      error: { code: errorCode(error), message: errorMessage(error) }
    })
  } finally {
    pendingRequestIds.delete(id)
  }
}

async function dispatchRequest(method, params) {
  switch (method) {
    case 'initialize':
      return initializeResult()
    case 'authenticate':
      return {}
    case 'session/new':
      return createSession(params)
    case 'session/resume':
    case 'session/load':
      return resumeSession(params)
    case 'session/set_config_option':
      return setConfigOption(params)
    case 'session/set_mode':
      return setMode(params)
    case 'session/set_model':
      return setLegacyModel(params)
    case 'session/prompt':
      return await runPrompt(params)
    case 'session/close':
      return closeSession(params)
    default:
      throw Object.assign(new Error(`Unsupported ACP method: ${method}`), { code: -32601 })
  }
}

function handleNotification(method, params) {
  if (method !== 'session/cancel') return
  const sessionId = recordString(params, 'sessionId')
  if (sessionId === undefined) return
  const session = sessions.get(sessionId)
  if (session === undefined || session.closed) return
  session.cancelled = true
  closeHelper(session)
}

function initializeResult() {
  return {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: {
        image: false,
        audio: false,
        embeddedContext: true
      },
      mcpCapabilities: {
        http: false,
        sse: false,
        acp: false
      },
      sessionCapabilities: {
        resume: {},
        close: {}
      }
    },
    agentInfo: {
      name: 'fake-opencode-acp',
      title: 'Fake OpenCode ACP',
      version: '2.0.0-e2e'
    }
  }
}

function createSession(params) {
  const sessionId = `fake-acp-session-${nextSessionNumber}`
  nextSessionNumber += 1
  return registerSession(sessionId, params)
}

function resumeSession(params) {
  const sessionId = recordString(params, 'sessionId')
  if (sessionId === undefined)
    throw Object.assign(new Error('Missing session ID'), { code: -32602 })
  const existing = sessions.get(sessionId)
  if (existing !== undefined && !existing.closed) {
    if (existing.mcp === undefined) startHelper(existing, findMcpServer(params))
    return sessionSetup(existing)
  }
  return registerSession(sessionId, params)
}

function registerSession(sessionId, params) {
  const session = {
    id: sessionId,
    mode: 'writellm-plan',
    model: MODEL_VALUES[0].value,
    effort: 'medium',
    cancelled: false,
    closed: false,
    helper: undefined,
    helperStarting: false,
    helperFailure: undefined,
    mcp: undefined,
    mcpReady: undefined
  }
  sessions.set(sessionId, session)
  startHelper(session, findMcpServer(params))
  return sessionSetup(session)
}

function sessionSetup(session) {
  return {
    sessionId: session.id,
    modes: {
      currentModeId: session.mode,
      availableModes: MODE_VALUES.map((mode) => ({
        id: mode.value,
        name: mode.name,
        description: mode.description
      }))
    },
    configOptions: configOptions(session)
  }
}

function configOptions(session) {
  return [
    {
      type: 'select',
      id: 'mode',
      name: 'Mode',
      description: 'WriteLLM native interaction profile.',
      category: 'mode',
      currentValue: session.mode,
      options: MODE_VALUES.map((mode) => ({
        value: mode.value,
        name: mode.name,
        description: mode.description
      }))
    },
    {
      type: 'select',
      id: 'model',
      name: 'Model',
      description: 'Deterministic synthetic model.',
      category: 'model',
      currentValue: session.model,
      options: MODEL_VALUES.map((model) => ({
        value: model.value,
        name: model.name,
        description: model.description
      }))
    },
    {
      type: 'select',
      id: 'effort',
      name: 'Reasoning effort',
      description: 'Deterministic synthetic effort.',
      category: 'thought_level',
      currentValue: session.effort,
      options: EFFORT_VALUES.map((effort) => ({
        value: effort.value,
        name: effort.name,
        description: effort.description
      }))
    }
  ]
}

function requireSession(params) {
  const sessionId = recordString(params, 'sessionId')
  if (sessionId === undefined)
    throw Object.assign(new Error('Missing session ID'), { code: -32602 })
  const session = sessions.get(sessionId)
  if (session === undefined || session.closed) {
    throw Object.assign(new Error('Unknown native session'), { code: -32602 })
  }
  return session
}

function setConfigOption(params) {
  const session = requireSession(params)
  const configId = recordString(params, 'configId')
  const value = recordString(params, 'value')
  if (configId === undefined || value === undefined) {
    throw Object.assign(new Error('Invalid config option request'), { code: -32602 })
  }
  if (configId === 'mode') {
    requireOption(MODE_VALUES, value)
    session.mode = value
  } else if (configId === 'model') {
    requireOption(MODEL_VALUES, value)
    session.model = value
  } else if (configId === 'effort') {
    requireOption(EFFORT_VALUES, value)
    session.effort = value
  } else {
    throw Object.assign(new Error('Unknown config option'), { code: -32602 })
  }
  return { configOptions: configOptions(session) }
}

function setMode(params) {
  const session = requireSession(params)
  const modeId = recordString(params, 'modeId')
  if (modeId === undefined) throw Object.assign(new Error('Missing mode ID'), { code: -32602 })
  requireOption(MODE_VALUES, modeId)
  session.mode = modeId
  return {}
}

function setLegacyModel(params) {
  const session = requireSession(params)
  const modelId = recordString(params, 'modelId')
  if (modelId === undefined) throw Object.assign(new Error('Missing model ID'), { code: -32602 })
  requireOption(MODEL_VALUES, modelId)
  session.model = modelId
  return {}
}

function requireOption(options, value) {
  if (!options.some((option) => option.value === value)) {
    throw Object.assign(new Error('Unsupported config value'), { code: -32602 })
  }
}

function closeSession(params) {
  const sessionId = recordString(params, 'sessionId')
  if (sessionId !== undefined) {
    const session = sessions.get(sessionId)
    if (session !== undefined) {
      session.closed = true
      closeHelper(session)
      sessions.delete(sessionId)
    }
  }
  setTimeout(() => shutdown(0), 30)
  return {}
}

function findMcpServer(params) {
  if (params === null || typeof params !== 'object') return undefined
  const servers = params.mcpServers
  if (!Array.isArray(servers)) return undefined
  for (const server of servers) {
    if (server === null || typeof server !== 'object') continue
    if (server.name === 'writellm' && typeof server.command === 'string') return server
  }
  return servers.find(
    (server) => server !== null && typeof server === 'object' && typeof server.command === 'string'
  )
}

function startHelper(session, server) {
  if (server === undefined || session.helper !== undefined || session.helperStarting) return
  session.helperStarting = true
  const args = Array.isArray(server.args)
    ? server.args.filter((arg) => typeof arg === 'string')
    : []
  const environment = helperEnvironment(server)
  let child
  try {
    child = spawn(server.command, args, {
      cwd: process.cwd(),
      env: environment,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
  } catch (error) {
    session.helperFailure = error
    session.helperStarting = false
    return
  }
  const client = createMcpClient(child)
  session.helper = { child, client }
  session.mcp = client
  session.mcpReady = client.ready
  session.mcpReady.catch((error) => {
    session.helperFailure = error
  })
  session.helperStarting = false
}

function helperEnvironment(server) {
  const environment = { ...process.env }
  if (!Array.isArray(server.env)) return environment
  for (const entry of server.env) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.name !== 'string' || typeof entry.value !== 'string') continue
    environment[entry.name] = entry.value
  }
  return environment
}

function createMcpClient(child) {
  const pending = new Map()
  let nextRequestId = 1
  let buffered = ''
  let closed = false

  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffered += chunk
    let newline = buffered.indexOf('\n')
    while (newline >= 0) {
      const line = buffered.slice(0, newline).trim()
      buffered = buffered.slice(newline + 1)
      if (line.length > 0) handleMcpMessage(line)
      newline = buffered.indexOf('\n')
    }
  })
  child.stderr.resume()
  child.on('error', (error) => failPending(error))
  child.on('exit', () => failPending(new Error('MCP helper exited before a response')))
  child.stdin.on('error', (error) => failPending(error))

  function handleMcpMessage(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch (error) {
      void error
      return
    }
    if (message === null || typeof message !== 'object') return
    if (!Object.hasOwn(message, 'id')) return
    const request = pending.get(message.id)
    if (request === undefined) return
    pending.delete(message.id)
    clearTimeout(request.timer)
    if (message.error !== undefined) {
      request.reject(new Error(mcpErrorMessage(message.error)))
    } else {
      request.resolve(message.result)
    }
  }

  function failPending(error) {
    if (closed) return
    closed = true
    for (const request of pending.values()) {
      clearTimeout(request.timer)
      request.reject(error)
    }
    pending.clear()
  }

  function sendRaw(text) {
    if (closed) throw new Error('MCP helper connection is closed')
    child.stdin.write(text)
  }

  function send(message) {
    sendRaw(`${JSON.stringify(message)}\n`)
  }

  function createRequest(method, params) {
    const id = nextRequestId
    nextRequestId += 1
    let timer
    const promise = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`MCP helper request timed out: ${method}`))
      }, MCP_REQUEST_TIMEOUT_MS)
      pending.set(id, { resolve, reject, timer })
    })
    return {
      id,
      timer,
      promise,
      message: { jsonrpc: '2.0', id, method, params }
    }
  }

  function request(method, params) {
    if (closed) return Promise.reject(new Error('MCP helper connection is closed'))
    const entry = createRequest(method, params)
    try {
      send(entry.message)
    } catch (error) {
      pending.delete(entry.id)
      clearTimeout(entry.timer)
      return Promise.reject(error)
    }
    return entry.promise
  }

  function notify(method, params) {
    if (closed) return
    try {
      send({ jsonrpc: '2.0', method, params })
    } catch (error) {
      void error
    }
  }

  const ready = (async () => {
    await request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'fake-opencode-acp', version: '2.0.0-e2e' }
    })
    notify('notifications/initialized')
    const result = await request('tools/list', {})
    if (result === null || typeof result !== 'object' || !Array.isArray(result.tools)) {
      throw new Error('MCP tools/list did not return a tool array')
    }
    return result.tools
      .flatMap((tool) =>
        tool !== null && typeof tool === 'object' && typeof tool.name === 'string'
          ? [tool.name]
          : []
      )
      .filter((name) => name.length > 0)
  })()

  function toolOutcome(result) {
    if (result === null || typeof result !== 'object') {
      return { ok: false, message: 'MCP tool result was not an object', raw: result }
    }
    if (result.isError !== true) return { ok: true, message: 'Completed', raw: result }
    const structured = result.structuredContent
    const error =
      structured !== null && typeof structured === 'object' ? structured.error : undefined
    const message =
      error !== null && typeof error === 'object' && typeof error.message === 'string'
        ? error.message
        : 'MCP tool returned an error'
    return { ok: false, message, raw: result }
  }

  /**
   * Sends one parallel batch as a single stdio write. Keeping the batch in one
   * write lets Main authorize all of its tool results against the same model
   * request before the continuation advances.
   */
  async function callTools(items) {
    if (closed) {
      return items.map(() => ({ ok: false, message: 'MCP helper connection is closed' }))
    }
    const entries = items.map((item) => ({
      item,
      request: createRequest('tools/call', {
        name: item.name,
        arguments: item.args
      })
    }))
    try {
      sendRaw(entries.map(({ request: entry }) => `${JSON.stringify(entry.message)}\n`).join(''))
    } catch (error) {
      for (const { request: entry } of entries) {
        pending.delete(entry.id)
        clearTimeout(entry.timer)
      }
      const message = errorMessage(error)
      return items.map(() => ({ ok: false, message }))
    }
    return await Promise.all(
      entries.map(({ request: entry }) =>
        entry.promise.then(toolOutcome, (error) => ({
          ok: false,
          message: errorMessage(error)
        }))
      )
    )
  }

  function close() {
    if (closed) return
    failPending(new Error('MCP helper connection closed'))
    try {
      child.stdin.end()
    } catch (error) {
      void error
    }
    try {
      child.kill('SIGTERM')
    } catch (error) {
      void error
    }
    const killer = setTimeout(() => {
      if (child.exitCode === null) {
        try {
          child.kill('SIGKILL')
        } catch (error) {
          void error
        }
      }
    }, 500)
    killer.unref?.()
  }

  return { ready, callTools, close }
}

function closeHelper(session) {
  if (session.helper === undefined) return
  const helper = session.helper
  session.helper = undefined
  session.mcp = undefined
  session.mcpReady = undefined
  helper.client.close()
}

async function runPrompt(params) {
  const session = requireSession(params)
  if (session.cancelled || session.closed) return { stopReason: 'cancelled' }
  if (session.mcpReady === undefined) {
    const cause = session.helperFailure
    throw new Error(
      cause === undefined
        ? 'The synthetic MCP helper was not declared for this session'
        : `The synthetic MCP helper was not available: ${errorMessage(cause)}`
    )
  }
  const tools = await withTimeout(session.mcpReady, MCP_REQUEST_TIMEOUT_MS)
  const available = new Set(tools)
  for (const name of REQUIRED_TOOLS) {
    if (!available.has(name)) {
      throw new Error(`The synthetic MCP helper did not list ${name}`)
    }
  }

  const prompt = JSON.stringify(params.prompt)
  if (prompt.includes(NARRATIVE_PROMPT)) return await runProposalPrompt(session, true)
  if (prompt.includes(TOOL_ONLY_PROMPT)) return await runProposalPrompt(session, false)

  sendAgentMessage(session, 'fake-early-stage', EARLY_STAGE, 23)
  sendAgentThought(session, 'fake-internal-thought', INTERNAL_THOUGHT)
  const batches = buildToolBatches()
  for (const [index, batch] of batches.entries()) {
    if (session.cancelled || session.closed) return { stopReason: 'cancelled' }
    await runToolBatch(session, batch)
    if (index === 0) sendAgentMessage(session, 'fake-middle-stage', MIDDLE_STAGE, 27)
  }
  if (session.cancelled || session.closed) return { stopReason: 'cancelled' }

  sendUnmatchedFailureSummary(session)
  sendFinalMessage(session)
  await delay(FINAL_NOTIFICATION_SETTLE_MS)
  return { stopReason: session.cancelled ? 'cancelled' : 'end_turn' }
}

async function runProposalPrompt(session, narrative) {
  const prefix = narrative ? 'fake-narrative' : 'fake-tool-only'
  if (narrative) {
    sendAgentMessage(
      session,
      `${prefix}-early-message`,
      'I’ll read the outline, then prepare a reviewable addition to the first section.'
    )
    sendAgentThought(session, `${prefix}-thought`, INTERNAL_THOUGHT)
  }
  const readItem = {
    name: 'read_outline',
    args: { limit: 10 },
    toolCallId: `${prefix}-read`,
    displayName: `${TOOL_PREFIX}read_outline`
  }
  const [readOutcome] = await runToolBatch(session, [readItem])
  const sectionId = readOutcome?.raw?.structuredContent?.data?.sections?.[0]?.sectionId
  if (readOutcome?.ok !== true || typeof sectionId !== 'string') {
    throw new Error('The deterministic proposal flow could not read a target section')
  }
  if (narrative) {
    sendAgentMessage(
      session,
      `${prefix}-review-message`,
      'I found Untitled Section. The proposed paragraph is ready for your review.'
    )
  }
  const submitItem = {
    name: 'submit_section_change',
    args: {
      sectionId,
      operations: [
        {
          type: 'insertTextBlocks',
          anchor: null,
          placement: 'end',
          blocks: [
            {
              clientRef: `${prefix}-paragraph`,
              blockType: 'paragraph',
              text: narrative
                ? 'ACP stage narrative preserved this reviewed paragraph.'
                : 'ACP tool-only turn produced this reviewed paragraph.'
            }
          ]
        }
      ],
      citationIds: []
    },
    toolCallId: `${prefix}-submit`,
    displayName: `${TOOL_PREFIX}submit_section_change`
  }
  await runToolBatch(session, [submitItem])
  await delay(FINAL_NOTIFICATION_SETTLE_MS)
  return { stopReason: session.cancelled || session.closed ? 'cancelled' : 'end_turn' }
}

function buildToolBatches() {
  const successes = [
    { name: 'get_writing_context', args: {} },
    { name: 'get_writing_context', args: { includeBrief: false } },
    { name: 'get_writing_context', args: { includeOutline: false } },
    { name: 'read_outline', args: { limit: 5 } },
    { name: 'read_outline', args: { limit: 1 } },
    { name: 'search_manuscript', args: { query: 'ACP presentation' } },
    { name: 'get_writing_context', args: { includeBrief: true, includeOutline: true } },
    { name: 'get_writing_context', args: { includeBrief: false, includeOutline: false } },
    { name: 'read_outline', args: { limit: 10, maxDepth: 1 } },
    { name: 'read_outline', args: { limit: 2, maxDepth: 3 } },
    { name: 'search_manuscript', args: { query: 'native activity' } },
    { name: 'search_manuscript', args: { query: 'timeline viewport' } },
    { name: 'get_writing_context', args: {} },
    { name: 'read_outline', args: { limit: 20 } },
    { name: 'read_outline', args: { limit: 3, maxDepth: 2 } },
    { name: 'search_manuscript', args: { query: 'composer' } },
    { name: 'search_manuscript', args: { query: 'scroll' } },
    { name: 'read_outline', args: { limit: 4 } },
    { name: 'get_writing_context', args: { includeBrief: true, includeOutline: false } },
    { name: 'search_manuscript', args: { query: 'final line' } }
  ]
  // These pass the typed request schema and fail inside the Main tool handler,
  // so they produce durable typed error results as well as failed display rows.
  const typedFailures = [
    {
      name: 'read_section',
      args: { sectionId: '00000000-0000-4000-8000-000000000000' }
    },
    {
      name: 'read_writing_skill',
      args: { uri: 'writellm://skills/e2e-missing/SKILL.md' }
    }
  ]
  // These are intentionally invalid at the request boundary. Main rejects them
  // before dispatch; the ACP display still records the failed native call.
  const invalidArguments = [
    { name: 'read_outline', args: { limit: 'invalid-before-valid-same-name' } },
    { name: 'read_section', args: {} },
    { name: 'read_writing_skill', args: {} }
  ]
  const all = [...invalidArguments, ...successes, ...typedFailures].map((item, index) => ({
    ...item,
    toolCallId: `fake-call-${String(index + 1).padStart(3, '0')}`,
    displayName: `${TOOL_PREFIX}${item.name}`
  }))
  const batches = []
  for (let index = 0; index < all.length; index += 6) batches.push(all.slice(index, index + 6))
  return batches
}

async function runToolBatch(session, batch) {
  for (const item of batch) {
    sendToolUpdate(session, item, 'pending', `Queued ${item.displayName}.`)
  }
  for (const item of batch) {
    const action = item.name.startsWith('submit_') ? 'Preparing' : 'Reading through'
    sendToolUpdate(session, item, 'in_progress', `${action} ${item.displayName}.`)
  }
  const results =
    session.mcp === undefined
      ? batch.map(() => ({ ok: false, message: 'MCP helper is unavailable' }))
      : await session.mcp.callTools(batch)
  for (let index = 0; index < batch.length; index += 1) {
    const item = batch[index]
    const result = results[index]
    if (result === undefined) continue
    const reviewPaused =
      item.name.startsWith('submit_') && result.ok === false && result.message === 'Cancelled'
    const completed = result.ok || reviewPaused
    sendToolUpdate(
      session,
      item,
      completed ? 'completed' : 'failed',
      reviewPaused
        ? `Proposal ready for review through ${item.displayName}.`
        : result.ok
          ? `Completed ${item.displayName}.`
          : `Failed ${item.displayName}: ${result.message}`
    )
  }
  return results
}

function sendToolUpdate(session, item, status, text) {
  const change = item.name.startsWith('submit_')
  sendSessionUpdate(session, {
    sessionUpdate: status === 'pending' ? 'tool_call' : 'tool_call_update',
    toolCallId: item.toolCallId,
    title: item.displayName,
    name: item.displayName,
    kind: change ? 'edit' : 'read',
    status,
    content: [{ type: 'content', content: { type: 'text', text } }]
  })
}

/**
 * A native display failure with no matching typed WriteLLM tool call. It proves
 * the timeline keeps unresolved native failures visible instead of dropping them.
 */
function sendUnmatchedFailureSummary(session) {
  sendSessionUpdate(session, {
    sessionUpdate: 'tool_call',
    toolCallId: 'fake-native-orphan-read-section',
    title: `${TOOL_PREFIX}read_section (unmatched native failure)`,
    name: `${TOOL_PREFIX}read_section`,
    kind: 'read',
    status: 'failed',
    content: [
      {
        type: 'content',
        content: {
          type: 'text',
          text: 'Native failure without a matching typed WriteLLM result.'
        }
      }
    ]
  })
}

function sendFinalMessage(session) {
  sendAgentMessage(session, 'fake-final-message', finalMessage())
}

function sendAgentMessage(session, messageId, text, chunkSize = 700) {
  for (const chunk of chunkText(text, chunkSize)) {
    sendSessionUpdate(session, {
      sessionUpdate: 'agent_message_chunk',
      messageId,
      content: { type: 'text', text: chunk }
    })
  }
}

function sendAgentThought(session, messageId, text) {
  sendSessionUpdate(session, {
    sessionUpdate: 'agent_thought_chunk',
    messageId,
    content: { type: 'text', text }
  })
}

function sendSessionUpdate(session, update) {
  writeMessage({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: session.id, update }
  })
}

function finalMessage() {
  const paragraphs = []
  for (let index = 1; index <= 30; index += 1) {
    const number = String(index).padStart(2, '0')
    paragraphs.push(
      `Paragraph ${number}. The synthetic OpenCode ACP session streams deterministic native activity so the desktop Agent can prove that long tool batches remain inside one bounded timeline, that the composer stays outside that scrolling surface, and that unresolved native failures stay visible after successful work collapses.`
    )
  }
  return [
    '# ACP presentation verification',
    '',
    'This response is generated by the local fake OpenCode ACP executable. It makes no provider request and reads no real project.',
    '',
    '## Parallel batches',
    '',
    '- Six typed read starts in batch one.',
    '- Six more typed reads in batch two.',
    '- Six mixed calls in batch three.',
    '- Final successes plus expected typed and protocol failures in batch four.',
    '',
    '## Long response body',
    '',
    ...paragraphs,
    '',
    'The unique final line follows.',
    '',
    FINAL_LINE
  ].join('\n')
}

function chunkText(text, size = 700) {
  const chunks = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + size, text.length)
    if (end < text.length) {
      const newline = text.lastIndexOf('\n', end)
      if (newline > start + 200) end = newline + 1
    }
    chunks.push(text.slice(start, end))
    start = end
  }
  return chunks
}

function recordString(value, key) {
  if (value === null || typeof value !== 'object') return undefined
  const entry = value[key]
  return typeof entry === 'string' && entry.length > 0 ? entry : undefined
}

function errorCode(error) {
  if (error !== null && typeof error === 'object' && Number.isSafeInteger(error.code)) {
    return error.code
  }
  return -32603
}

function errorMessage(error) {
  if (error instanceof Error && error.message.length > 0) return error.message.slice(0, 500)
  return 'Fake ACP request failed'
}

function mcpErrorMessage(error) {
  if (error !== null && typeof error === 'object' && typeof error.message === 'string') {
    return error.message.slice(0, 500)
  }
  return 'MCP request failed'
}

function writeMessage(message) {
  if (shuttingDown) return
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function withTimeout(promise, milliseconds) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('The synthetic MCP helper did not become ready in time'))
    }, milliseconds)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function delay(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds)
  })
}

function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  for (const session of sessions.values()) closeHelper(session)
  sessions.clear()
  setTimeout(() => process.exit(code), 40)
}
