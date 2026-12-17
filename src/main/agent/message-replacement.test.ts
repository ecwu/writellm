import { describe, expect, it } from 'vitest'
import {
  assistant,
  createDatabase,
  createService,
  FakeAgentRuntime
} from './session-service.test-support'

const editorContext = { activeSectionId: null, activeBlockId: null, selectedBlockIds: [] }

describe('ACP native session message replacement', () => {
  it('clears the stale native session in the replacement transaction', async () => {
    const database = await createDatabase()
    const runtime = new FakeAgentRuntime()
    const service = createService(database, runtime)
    const agentSessionId = service.createSession('Editing').agentSessionId
    const first = await service.startRun({ agentSessionId, prompt: 'Original', editorContext })
    await runtime.active().emit({
      type: 'assistant_message',
      modelRequestId: runtime.active().input.modelRequestId,
      message: assistant('Original answer', 'original-answer')
    })
    runtime.active().resolve()
    await first.completion
    database.immediate((db) =>
      db
        .prepare('UPDATE agent_sessions SET acp_session_id = ? WHERE agent_session_id = ?')
        .run('stale-native-session', agentSessionId)
    )

    const state = service
      .listSessions()
      .find((session) => session.agentSessionId === agentSessionId)?.messageEdit
    if (state?.targetEventId == null) throw new Error('Missing editable message')
    const restarted = await service.editLastMessageAndRestart({
      agentSessionId,
      targetEventId: state.targetEventId,
      expectedThroughSequence: state.throughSequence,
      content: 'Edited prompt',
      editorContext
    })

    expect(
      database.immediate((db) =>
        db
          .prepare('SELECT acp_session_id FROM agent_sessions WHERE agent_session_id = ?')
          .pluck()
          .get(agentSessionId)
      )
    ).toBeNull()
    await runtime.active().emit({
      type: 'assistant_message',
      modelRequestId: runtime.active().input.modelRequestId,
      message: assistant('Edited answer', 'edited-answer')
    })
    runtime.active().resolve()
    await restarted.completion
    await service.close()
    database.close()
  })
})
