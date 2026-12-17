import { join } from 'node:path'
import { expect, launchApp, scenario, sectionEditor, test } from './fixtures'
import { agentToggle } from './application-menu'
import { createProject } from './helpers/project'
import { pressAppShortcut } from './application-menu'

test(
  'reads manuscript context through OpenCode stdio MCP in the desktop Agent',
  scenario('agent.acp-opencode-read-tools'),
  async ({ testRoot }) => {
    test.skip(
      process.env.WRITELLM_ACP_LIVE !== 'opencode',
      'Set WRITELLM_ACP_LIVE=opencode for this local harness scenario'
    )
    test.setTimeout(240_000)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, 'ACP read tools')
      const editor = sectionEditor(launched.page)
      await editor.fill('Inspect this paragraph with ACP tools.')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')

      if ((await agentToggle(launched.page).getAttribute('aria-pressed')) !== 'true')
        await agentToggle(launched.page).click()
      const panel = launched.page.getByTestId('agent-panel')
      await panel.getByTestId('agent-harness-selector').click()
      await launched.page.getByTestId('agent-harness-option-opencode').click()
      const selector = panel.getByTestId('agent-acp-model-selector')
      await expect(selector).toBeVisible({ timeout: 60_000 })
      await expect(selector).toBeEnabled({ timeout: 60_000 })
      await expect(selector).not.toContainText('Loading models')

      const composer = panel.locator('#agent-message')
      await expect(composer).toBeEnabled({ timeout: 60_000 })
      await composer.fill(
        'Use get_writing_context and read_section to inspect the active section. Then reply with exactly the current section text and nothing else. Do not propose any changes.'
      )
      await panel.getByRole('button', { name: 'Send', exact: true }).click()
      await expect
        .poll(
          async () =>
            await launched.page.evaluate(async () => {
              const project = (await window.desktop.projects.lifecycle()).activeProject
              if (project === undefined || project === null) throw new Error('Project is not open')
              const session = (
                await window.desktop.agent.listSessions({
                  projectSessionId: project.projectSessionId
                })
              )[0]
              if (session === undefined) throw new Error('Agent session is missing')
              const run = (
                await window.desktop.agent.listRuns({
                  projectSessionId: project.projectSessionId,
                  agentSessionId: session.agentSessionId
                })
              )[0]
              if (run?.status === 'failed') throw new Error(run.errorCode ?? 'ACP run failed')
              if (run?.status === 'interrupted') throw new Error('ACP run was interrupted')
              return run?.status ?? 'running'
            }),
          { timeout: 180_000 }
        )
        .toBe('completed')

      const truth = await launched.page.evaluate(async () => {
        const project = (await window.desktop.projects.lifecycle()).activeProject
        if (project === undefined || project === null) throw new Error('Project is not open')
        const session = (
          await window.desktop.agent.listSessions({ projectSessionId: project.projectSessionId })
        )[0]
        if (session === undefined) throw new Error('Agent session is missing')
        const events = await window.desktop.agent.listEvents({
          projectSessionId: project.projectSessionId,
          agentSessionId: session.agentSessionId
        })
        const proposals = await window.desktop.agent.listProposals({
          projectSessionId: project.projectSessionId,
          agentSessionId: session.agentSessionId
        })
        return { events, proposals }
      })
      expect(truth.events.events.map((event) => event.type)).toContain('acp_progress')
      const toolNames = truth.events.events.flatMap((event) =>
        event.type === 'tool_call' && typeof event.payload.toolName === 'string'
          ? [event.payload.toolName]
          : []
      )
      expect(toolNames).toContain('get_writing_context')
      expect(toolNames).toContain('read_section')
      expect(truth.events.events).toContainEqual(
        expect.objectContaining({
          type: 'assistant_message',
          payload: expect.objectContaining({
            content: expect.stringContaining('Inspect this paragraph with ACP tools.')
          })
        })
      )
      expect(truth.proposals).toEqual([])
      await expect(panel.getByTestId('agent-status')).toContainText('Ready')
    } finally {
      await launched.app.close()
    }
  }
)
