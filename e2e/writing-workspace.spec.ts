import { pressAppShortcut } from './application-menu'
import { agentToggle, openAppMenu, clickAppMenuItem, expectAppMenuItem } from './application-menu'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { IPC_CHANNELS } from '../src/shared/contracts/channels'
import {
  expect,
  expectActiveProject,
  expectBlockedInlineHandlerReports,
  launchApp,
  scenario,
  sectionEditor,
  test
} from './fixtures'
import { createProject, closeProject } from './helpers/project'

async function expectBriefTitle(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: 'Brief', exact: true }).click()
  const brief = page.getByRole('dialog', { name: 'Manuscript brief' })
  await expect(brief.getByLabel('Title')).toHaveValue(title)
  await brief.getByRole('button', { name: 'Close', exact: true }).first().click()
  await expect(brief).not.toBeVisible()
}

async function createSection(page: Page, title: string, parentTitle?: string): Promise<void> {
  await page.getByRole('button', { name: 'Edit outline', exact: true }).click()
  const outline = page.getByRole('dialog', { name: 'Outline editor' })
  if (parentTitle === undefined) {
    await outline.getByRole('button', { name: 'New section', exact: true }).click()
  } else {
    await outline
      .getByTestId(/^outline-editor-section-/)
      .filter({ hasText: parentTitle })
      .locator('button[id^="outline-tree-item-"]')
      .click()
    await outline.getByRole('button', { name: 'Add subsection', exact: true }).click()
  }
  const dialog = page.getByRole('dialog', { name: 'Create section' })
  await dialog.getByLabel('Section title').fill(title)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  const createdItem = outline.getByTestId(/^outline-editor-section-/).filter({ hasText: title })
  await createdItem.getByRole('button').first().click()
  await expect(createdItem).toHaveAttribute('aria-selected', 'true')
  await outline.getByRole('button', { name: 'Open in editor', exact: true }).click()
  await expect(outline).not.toBeVisible()
  await expect(page.getByLabel('Section title')).toHaveValue(title)
}

async function saveEditorText(page: Page, text: string): Promise<void> {
  const editor = sectionEditor(page)
  await expect(editor).toBeVisible()
  await editor.click()
  await page.keyboard.type(text)
  await pressAppShortcut(page, 'ControlOrMeta+s')
  await expect(page.getByText('Saved', { exact: true }).last()).toBeVisible()
}

function titleMetrics(element: HTMLElement): {
  height: number
  lineHeight: number
  clientWidth: number
  scrollWidth: number
  clientHeight: number
  scrollHeight: number
} {
  const style = getComputedStyle(element)
  return {
    height: element.getBoundingClientRect().height,
    lineHeight: Number.parseFloat(style.lineHeight),
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight
  }
}

async function moveSectionUp(page: Page, sourceTitle: string): Promise<void> {
  await page.getByRole('button', { name: 'Edit outline', exact: true }).click()
  const outline = page.getByRole('dialog', { name: 'Outline editor' })
  await outline
    .getByTestId(/^outline-editor-section-/)
    .filter({ hasText: sourceTitle })
    .locator('button[id^="outline-tree-item-"]')
    .click()
  await outline.getByRole('button', { name: 'Up', exact: true }).click()
  await outline.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(outline).not.toBeVisible()
}

async function placeCaret(paragraph: Locator, offset?: number): Promise<void> {
  await paragraph.evaluate((element, offset) => {
    const text = element.firstChild
    if (!(text instanceof Text)) throw new Error('Expected a plain-text paragraph')
    ;(element.closest('[contenteditable]') as HTMLElement).focus()
    const range = document.createRange()
    range.setStart(text, offset ?? text.length)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
  }, offset)
}

test(
  'preserves editor selection and undo history across saves',
  scenario('manuscript.editor-save-continuity', ['@packaged']),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, 'Editor continuity')
      const editor = sectionEditor(launched.page)
      await expect(editor).toBeVisible()
      await editor.click()
      await launched.page.keyboard.type('First paragraph')
      await launched.page.keyboard.press('Enter')
      await launched.page.keyboard.type('Second paragraph')
      await launched.page.keyboard.press('Enter')
      await launched.page.keyboard.type('Third paragraph')
      for (let index = 0; index < 20; index += 1) {
        await launched.page.keyboard.press('Enter')
        await launched.page.keyboard.type(`Later paragraph ${index}`)
      }
      // Let autosave also separate this initial typing from the next history event.
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()
      const instance = await editor.elementHandle()
      if (instance === null) throw new Error('Editor missing')
      const third = editor.locator('.bn-inline-content').nth(2)
      await third.scrollIntoViewIfNeeded()
      const scroll = await editor.evaluate((element) => {
        const positions: number[] = []
        for (let parent = element.parentElement; parent; parent = parent.parentElement)
          positions.push(parent.scrollTop)
        return positions
      })
      await placeCaret(third, 'Third paragrap'.length)
      await launched.page.keyboard.type('X')
      const selection = await editor.evaluate(() => {
        const selection = window.getSelection()
        return { text: selection?.anchorNode?.textContent, offset: selection?.anchorOffset }
      })
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()
      expect(await instance.evaluate((element) => element.isConnected)).toBe(true)
      expect(
        await editor.evaluate(() => {
          const selection = window.getSelection()
          return { text: selection?.anchorNode?.textContent, offset: selection?.anchorOffset }
        })
      ).toEqual(selection)
      expect(
        await editor.evaluate((element) => {
          const positions: number[] = []
          for (let parent = element.parentElement; parent; parent = parent.parentElement)
            positions.push(parent.scrollTop)
          return positions
        })
      ).toEqual(scroll)
      await launched.page.keyboard.type('Y')
      await launched.page.keyboard.press('Shift+ArrowLeft')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()
      await expect(third).toContainText('Third paragrapXYh')
      expect(await editor.evaluate(() => window.getSelection()?.toString())).toBe('Y')
      await launched.page.keyboard.press('ControlOrMeta+z')
      await expect(third).toContainText('Third paragrapXh')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()
      await launched.page.keyboard.press('ControlOrMeta+Shift+z')
      await expect(third).toContainText('Third paragrapXYh')
      await launched.page.keyboard.press('ControlOrMeta+z')
      await launched.page.keyboard.press('ControlOrMeta+z')
      await expect(third).toHaveText('Third paragraph')
    } finally {
      await launched.app.close()
    }
  }
)

async function currentEditorRevision(page: Page) {
  return page.evaluate(async () => {
    const lifecycle = await window.desktop.projects.lifecycle()
    const projectSessionId = lifecycle.activeProject?.projectSessionId
    if (!projectSessionId) throw new Error('Project missing')
    const workspace = await window.desktop.manuscript.workspace({ projectSessionId })
    const sectionId = workspace.sections[0]?.section.sectionId
    if (!sectionId) throw new Error('Section missing')
    return (await window.desktop.editor.loadSection({ projectSessionId, sectionId })).revision
  })
}

// Main-only test instrumentation: hold the first persistence reply after it commits.
// No production/preload API or timing seam is added.
async function holdEditorSaveReply(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }, channel) => {
    const handlers = (
      ipcMain as unknown as {
        _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>>
      }
    )._invokeHandlers
    const original = handlers.get(channel)
    if (!original) throw new Error('Save handler missing')
    let release = (): void => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const state = { calls: 0, entered: false, release }
    ;(globalThis as unknown as { editorSaveGate: typeof state }).editorSaveGate = state
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, async (...args) => {
      state.calls += 1
      const result = await original(...args)
      if (state.calls === 1) {
        state.entered = true
        await gate
      }
      return result
    })
  }, IPC_CHANNELS.editorSaveSectionDocument)
}

async function saveGateState(app: ElectronApplication) {
  return app.evaluate(() => {
    const state = (
      globalThis as unknown as {
        editorSaveGate: { entered: boolean; calls: number }
      }
    ).editorSaveGate
    return { entered: state.entered, calls: state.calls }
  })
}

async function releaseSaveReply(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    ;(globalThis as unknown as { editorSaveGate?: { release(): void } }).editorSaveGate?.release()
  })
}

test(
  'retains input and serializes saves while a persistence reply is delayed',
  scenario('manuscript.editor-save-race', ['@packaged']),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, 'Save race')
      await launched.page.getByRole('button', { name: 'Knowledge', exact: true }).click()
      await expect(launched.page.getByTestId('workspace-tab-knowledge')).toBeVisible()
      await launched.page
        .getByTestId(/^workspace-tab-section:/)
        .locator('.dv-default-tab-content')
        .click()
      await expect(sectionEditor(launched.page)).toBeVisible()
      await saveEditorText(launched.page, 'Base ')
      const editor = sectionEditor(launched.page)
      await placeCaret(editor.locator('.bn-inline-content').first())
      const instance = await editor.elementHandle()
      await holdEditorSaveReply(launched.app)
      await launched.page.keyboard.type('A')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect.poll(() => saveGateState(launched.app)).toEqual({ entered: true, calls: 1 })
      await launched.page.keyboard.type('B')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(editor).toContainText('Base AB')
      expect((await saveGateState(launched.app)).calls).toBe(1)
      await releaseSaveReply(launched.app)
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()
      expect(await instance?.evaluate((element) => element.isConnected)).toBe(true)
      expect(JSON.stringify((await currentEditorRevision(launched.page)).content)).toContain(
        'Base AB'
      )
      expect((await saveGateState(launched.app)).calls).toBe(2)

      // A later external revision must not replace the draft or be hidden by a late local reply.
      await placeCaret(editor.locator('.bn-inline-content').first())
      await holdEditorSaveReply(launched.app)
      await launched.page.keyboard.type('C')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect.poll(() => saveGateState(launched.app)).toEqual({ entered: true, calls: 1 })
      const external = await launched.page.evaluate(async () => {
        const projectSessionId = (await window.desktop.projects.lifecycle()).activeProject
          ?.projectSessionId
        if (!projectSessionId) throw new Error('Project missing')
        const workspace = await window.desktop.manuscript.workspace({ projectSessionId })
        const sectionId = workspace.sections[0].section.sectionId
        const { revision } = await window.desktop.editor.loadSection({
          projectSessionId,
          sectionId
        })
        const saved = await window.desktop.editor.saveSectionDocument({
          projectSessionId,
          sectionId,
          baseRevisionId: revision.sectionRevisionId,
          baseContentHash: revision.contentHash,
          document: [
            {
              ...revision.content[0],
              content: [{ type: 'text', text: 'External authority', styles: {} }]
            }
          ]
        })
        if (!saved.ok) throw new Error('External save failed')
        return {
          projectSessionId,
          reason: 'replacement' as const,
          sections: [{ sectionId, sectionRevisionId: saved.result.revision.sectionRevisionId }]
        }
      })
      await launched.app.evaluate(
        ({ BrowserWindow }, { channel, event }) => {
          BrowserWindow.getAllWindows()[0]?.webContents.send(channel, event)
        },
        { channel: IPC_CHANNELS.manuscriptReplacementChanged, event: external }
      )
      await expect(launched.page.getByText(/This section changed elsewhere/)).toBeVisible()
      await expect(editor).toContainText('Base ABC')
      await releaseSaveReply(launched.app)
      // Wait for the pending reply's continuation before checking conflict preservation.
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(launched.page.getByText(/This section changed elsewhere/)).toBeVisible()
      expect((await currentEditorRevision(launched.page)).sectionRevisionId).toBe(
        external.sections[0].sectionRevisionId
      )
      await launched.page.getByRole('button', { name: 'Knowledge', exact: true }).click()
      await expect(editor).toContainText('Base ABC')
      await expect(launched.page.getByTestId('workspace-tab-knowledge')).toHaveCount(1)
      await openAppMenu(launched.page, 'Layout')
      await clickAppMenuItem(launched.page, 'Knowledge', true)
      await expect(editor).toContainText('Base ABC')
      await openAppMenu(launched.page, 'Layout')
      await expectAppMenuItem(launched.page, 'Knowledge', { checked: true }, true)
      await launched.page.keyboard.press('Escape')
      await launched.page.getByRole('button', { name: 'Reload canonical version' }).click()
      await expect(editor).toContainText('External authority')
      await editor.click()
      await launched.page.keyboard.press('ControlOrMeta+z')
      await expect(editor).toContainText('External authority')
      await expect(editor).not.toContainText('Base ABC')
    } finally {
      await releaseSaveReply(launched.app)
      await launched.app.close()
    }
  }
)

test(
  'defers autosave and refuses final flush during input-method composition',
  scenario('manuscript.editor-composition', ['@packaged']),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, 'Composition')
      await saveEditorText(launched.page, 'Before ')
      const before = await currentEditorRevision(launched.page)
      const editor = sectionEditor(launched.page)
      await placeCaret(editor.locator('.bn-inline-content').first())
      const instance = await editor.elementHandle()
      await editor.dispatchEvent('compositionstart', { data: '' })
      await launched.page.keyboard.insertText('中文')
      // Deliberately cross the 1.5-second autosave boundary while composing.
      await launched.page.waitForTimeout(1_800)
      expect((await currentEditorRevision(launched.page)).sectionRevisionId).toBe(
        before.sectionRevisionId
      )
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(
        launched.page.getByText('Finish choosing the input-method text, then retry the operation.')
      ).toBeVisible()
      const projectSessionId = await launched.page.evaluate(
        async () => (await window.desktop.projects.lifecycle()).activeProject?.projectSessionId
      )
      if (!projectSessionId) throw new Error('Project missing')
      await launched.app.evaluate(
        ({ ipcMain, BrowserWindow }, { channels, projectSessionId }) => {
          const state = { saves: 0, acknowledgements: 0, rejections: 0 }
          ;(globalThis as unknown as { compositionFlush: typeof state }).compositionFlush = state
          const handlers = (
            ipcMain as unknown as {
              _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>>
            }
          )._invokeHandlers
          for (const [channel, field] of [
            [channels.editorFinalFlushSave, 'saves'],
            [channels.editorFlushAck, 'acknowledgements']
          ] as const) {
            const original = handlers.get(channel)
            if (!original) throw new Error('Flush handler missing')
            ipcMain.removeHandler(channel)
            ipcMain.handle(channel, (...args) => {
              state[field] += 1
              return original(...args)
            })
          }
          ipcMain.on(channels.diagnosticsReportRendererError, (_event, report) => {
            if (report.source === 'writing-workspace.final-flush') state.rejections += 1
          })
          for (const purpose of ['close', 'snapshot', 'export', 'mutation']) {
            BrowserWindow.getAllWindows()[0]?.webContents.send(channels.editorFlushRequest, {
              projectSessionId,
              closingToken: globalThis.crypto.randomUUID(),
              bodyRequired: true,
              purpose
            })
          }
        },
        { channels: IPC_CHANNELS, projectSessionId }
      )
      await expect
        .poll(() =>
          launched.app.evaluate(
            () =>
              (
                globalThis as unknown as {
                  compositionFlush: { saves: number; acknowledgements: number; rejections: number }
                }
              ).compositionFlush
          )
        )
        .toEqual({ saves: 0, acknowledgements: 0, rejections: 4 })
      expect((await currentEditorRevision(launched.page)).sectionRevisionId).toBe(
        before.sectionRevisionId
      )
      await expect(editor).toHaveAttribute('contenteditable', 'true')
      await editor.dispatchEvent('compositionend', { data: '中文' })
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()
      expect(await instance?.evaluate((element) => element.isConnected)).toBe(true)
      await expect(editor).toContainText('Before 中文')
      expect(JSON.stringify((await currentEditorRevision(launched.page)).content)).toContain(
        'Before 中文'
      )
      await launched.page.keyboard.insertText('继续')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()
      await expect(editor).toContainText('Before 中文继续')
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'creates, locates, follows up, and resolves a manuscript comment',
  scenario('manuscript.comment-thread', ['@packaged']),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, 'Comment thread')
      const editor = sectionEditor(launched.page)
      await editor.click()
      await launched.page.keyboard.type('Alpha review sentence')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()
      await editor
        .locator('.bn-inline-content', { hasText: 'Alpha review sentence' })
        .evaluate((element) => {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
          const nodes: Text[] = []
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
            nodes.push(node as Text)
          const total = nodes.reduce((length, node) => length + node.data.length, 0)
          const range = document.createRange()
          let offset = 0
          for (const node of nodes) {
            if (
              total - 'sentence'.length >= offset &&
              total - 'sentence'.length < offset + node.data.length
            )
              range.setStart(node, total - 'sentence'.length - offset)
            offset += node.data.length
          }
          const last = nodes.at(-1)
          if (last === undefined) throw new Error('Paragraph text node is unavailable')
          range.setEnd(last, last.data.length)
          const selection = window.getSelection()
          selection?.removeAllRanges()
          selection?.addRange(range)
          ;(element as HTMLElement).focus()
          document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
        })
      const addComment = launched.page.getByRole('button', { name: 'Add comment', exact: true })
      await expect(addComment).toBeVisible()
      await launched.page.keyboard.press('ControlOrMeta+Alt+Shift+m')
      await expect(launched.page.getByPlaceholder('Add a comment…')).toHaveCount(0)
      await launched.page.keyboard.press('ControlOrMeta+Alt+m')

      const draft = launched.page.getByPlaceholder('Add a comment…')
      await expect(draft).toBeVisible()
      await draft.fill('Needs clarity.')
      await launched.page.getByRole('button', { name: 'Comment', exact: true }).click()
      await expect(launched.page.getByText('Needs clarity.', { exact: true })).toBeVisible()
      await launched.page.getByText('Needs clarity.', { exact: true }).click()
      await expect(launched.page.locator('.writellm-comment-anchor-selected')).toBeVisible()
      await launched.page.getByRole('button', { name: 'Edit comment', exact: true }).click()
      const editedComment = launched.page.locator('textarea[rows="3"]:not([placeholder])')
      await editedComment.fill('Needs clarity updated.')
      await launched.page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(launched.page.getByText('Needs clarity updated.', { exact: true })).toBeVisible()

      await launched.page.getByRole('button', { name: 'Manuscript', exact: true }).click()
      await expect(editor).toHaveAttribute('contenteditable', 'true')
      await editor.click()
      await launched.page.keyboard.press('ArrowLeft')
      await expect.poll(() => editor.evaluate(() => window.getSelection()?.isCollapsed)).toBe(true)
      await expect(addComment).not.toBeVisible()
      await editor
        .locator('.bn-inline-content', { hasText: 'Alpha review sentence' })
        .evaluate((element) => {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
          const nodes: Text[] = []
          for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
            nodes.push(node as Text)
          const total = nodes.reduce((length, node) => length + node.data.length, 0)
          const range = document.createRange()
          let offset = 0
          for (const node of nodes) {
            if (
              total - 'sentence'.length >= offset &&
              total - 'sentence'.length < offset + node.data.length
            )
              range.setStart(node, total - 'sentence'.length - offset)
            offset += node.data.length
          }
          const last = nodes.at(-1)
          if (last === undefined) throw new Error('Paragraph text node is unavailable')
          range.setEnd(last, last.data.length)
          const selection = window.getSelection()
          selection?.removeAllRanges()
          selection?.addRange(range)
          ;(element as HTMLElement).focus()
          document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
        })
      await editor.dispatchEvent('pointerup')
      await expect(addComment).toBeVisible()
      await addComment.click()
      await launched.page.getByPlaceholder('Add a comment…').fill('Second comment.')
      await launched.page.getByRole('button', { name: 'Comment', exact: true }).click()
      await expect(launched.page.getByText('Second comment.', { exact: true })).toBeVisible()
      await expect(launched.page.locator('.writellm-comment-anchor').first()).toBeVisible()
      await launched.page.locator('.writellm-comment-anchor').first().click()
      const overlapDialog = launched.page.getByRole('dialog', { name: 'Select a comment' })
      await expect(overlapDialog).toBeVisible()
      await expect(
        overlapDialog
          .getByRole('button')
          .filter({ hasText: /Needs clarity updated\.|Second comment\./u })
      ).toHaveCount(2)
      await overlapDialog.getByRole('button').filter({ hasText: 'Needs clarity updated.' }).click()
      await expect(launched.page.getByPlaceholder('Follow up…')).toBeVisible()
      const rebasedEvents = launched.page.getByText('Anchor Rebased', { exact: true })
      const priorRebaseCount = await rebasedEvents.count()
      await expect(editor).toHaveAttribute('contenteditable', 'true')
      await editor.click()
      await editor
        .locator('.bn-inline-content')
        .first()
        .evaluate((element) => {
          const range = document.createRange()
          range.selectNodeContents(element)
          range.collapse(false)
          const selection = window.getSelection()
          selection?.removeAllRanges()
          selection?.addRange(range)
          ;(element as HTMLElement).focus()
          document.dispatchEvent(new Event('selectionchange', { bubbles: true }))
        })
      await launched.page.keyboard.type(' Updated.')
      await expect(editor).toContainText('Alpha review sentence Updated.')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect.poll(() => rebasedEvents.count()).toBeGreaterThan(priorRebaseCount)
      await expect(rebasedEvents.last()).toBeVisible()
      await launched.page.getByPlaceholder('Follow up…').fill('Author follow up.')
      await launched.page.getByRole('button', { name: 'Reply', exact: true }).click()
      await expect(launched.page.getByText('Author follow up.', { exact: true })).toBeVisible()
      await launched.page.getByRole('button', { name: 'Resolve', exact: true }).click()
      await expect(launched.page.getByText('resolved', { exact: true })).toBeVisible()
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'keeps text shortcuts separate from panels and matches application modifiers exactly',
  scenario('manuscript.keyboard-shortcuts'),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    const page = launched.page
    try {
      await pressAppShortcut(page, 'ControlOrMeta+Shift+n')
      await expect(page.getByRole('dialog', { name: 'Create project' })).toHaveCount(0)
      await pressAppShortcut(page, 'ControlOrMeta+n')
      const create = page.getByRole('dialog', { name: 'Create project' })
      await expect(create).toBeVisible()
      await create.getByLabel('Project name').fill('Keyboard separation')
      await create.getByRole('button', { name: 'Choose location' }).click()
      await expectActiveProject(page, 'Keyboard separation')

      const editor = sectionEditor(page)
      const sidebar = page.getByRole('button', { name: 'Move Outline', exact: true })
      const agent = agentToggle(page)
      await expect(agent).toHaveAttribute('aria-pressed', 'true')
      await agent.click()
      await expect(sidebar).toBeVisible()
      await expect(agent).toHaveAttribute('aria-pressed', 'false')
      await editor.fill('Formatting survives shortcuts')
      await editor.selectText()
      await expect(page.getByRole('button', { name: 'Bold', exact: true })).toBeVisible()
      await page.keyboard.press('ControlOrMeta+b')
      await expect(editor.locator('strong')).toContainText('Formatting survives shortcuts')
      await expect(sidebar).toBeVisible()

      for (const target of [editor, page.getByLabel('Section title')]) {
        await target.focus()
        for (const modifier of ['Control', 'Meta']) {
          for (const extra of ['', 'Shift+', 'Alt+', 'Alt+Shift+']) {
            for (const key of ['b', 'j']) {
              await target.press(`${modifier}+${extra}${key}`)
              await expect(sidebar).toBeVisible()
              await expect(agent).toHaveAttribute('aria-pressed', 'false')
            }
          }
        }
      }
      await agent.focus()
      await agent.press('Enter')
      await expect(agent).toHaveAttribute('aria-pressed', 'true')
      await agent.press('Space')
      await expect(agent).toHaveAttribute('aria-pressed', 'false')
      const sidebarToggle = page.getByRole('button', { name: 'Toggle Outline', exact: true })
      await sidebarToggle.focus()
      await sidebarToggle.press('Enter')
      await expect(sidebar).not.toBeVisible()
      await sidebarToggle.press('Space')
      await expect(sidebar).toBeVisible()
      await sidebarToggle.click()
      await expect(sidebar).not.toBeVisible()
      await sidebarToggle.click()
      await expect(sidebar).toBeVisible()

      await editor.focus()
      await pressAppShortcut(page, 'ControlOrMeta+Alt+f')
      await expect(page.getByTestId('manuscript-find-input')).toHaveCount(0)
      await pressAppShortcut(page, 'ControlOrMeta+f')
      await expect(page.getByTestId('manuscript-find-input')).toBeVisible()
      await page.getByRole('button', { name: 'Close Find' }).click()
      await pressAppShortcut(page, 'ControlOrMeta+Alt+,')
      await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0)
      await pressAppShortcut(page, 'ControlOrMeta+,')
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
      await page.keyboard.press('Escape')

      const firstTitle = await page.getByLabel('Section title').inputValue()
      await createSection(page, 'Second keyboard section')
      await editor.focus()
      await page.keyboard.press('ControlOrMeta+Alt+Shift+ArrowUp')
      await expect(page.getByLabel('Section title')).toHaveValue('Second keyboard section')
      await page.keyboard.press('ControlOrMeta+Alt+ArrowUp')
      await expect(page.getByLabel('Section title')).toHaveValue(firstTitle)
      await page.keyboard.press('ControlOrMeta+Alt+ArrowDown')
      await expect(page.getByLabel('Section title')).toHaveValue('Second keyboard section')
      await editor.fill('Saved by exact shortcut')
      await pressAppShortcut(page, 'ControlOrMeta+s')
      await expect(page.getByText('Saved', { exact: true }).last()).toBeVisible()
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'resizes the project sidebar with pointer and keyboard controls',
  scenario('manuscript.sidebar-resizes'),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, 'Resizable project sidebar')
      const page = launched.page
      // Free enough room to verify growth without hitting the central document minimum.
      await agentToggle(page).click()
      const tool = page.getByTestId('workbench-tool-outline')
      const width = () => tool.evaluate((element) => element.getBoundingClientRect().width)
      const initial = await width()
      const menu = page.getByRole('button', { name: 'Move Outline', exact: true })
      await menu.focus()
      await menu.press('Enter')
      await page.getByRole('menuitem', { name: 'Increase panel width' }).focus()
      await page.keyboard.press('Enter')
      await expect.poll(width).toBeGreaterThan(initial + 30)
      const bounds = await tool.boundingBox()
      if (!bounds) throw new Error('Outline bounds missing')
      const prior = await width()
      await page.mouse.move(bounds.x + bounds.width, bounds.y + bounds.height / 2)
      await page.mouse.down()
      await page.mouse.move(bounds.x + bounds.width + 60, bounds.y + bounds.height / 2, {
        steps: 10
      })
      await page.mouse.up()
      await expect.poll(width).toBeGreaterThan(prior + 30)
      await openAppMenu(page, 'Layout')
      await clickAppMenuItem(page, 'Reset layout', false)
      await expect(tool).toBeVisible()
      await expect(page.getByTestId('agent-panel')).toBeVisible()
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'keeps BlockNote formatting and slash menus keyboard-usable',
  scenario('manuscript.blocknote-054-controls', ['@packaged']),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, 'BlockNote controls')
      const editor = sectionEditor(launched.page)
      await editor.click()
      await launched.page.keyboard.type('Toolbar')
      for (let index = 0; index < 7; index += 1) {
        await launched.page.keyboard.press('Shift+ArrowLeft')
      }
      const bold = launched.page.getByRole('button', { name: 'Bold', exact: true })
      await expect(bold).toBeVisible()
      await expect(
        launched.page.getByRole('button', { name: 'Open Agent quick actions' })
      ).toBeVisible()
      await bold.dispatchEvent('click')

      await editor.click()
      await launched.page.keyboard.press('End')
      await launched.page.keyboard.press('Enter')
      await launched.page.keyboard.type('/merm')
      const slashMenu = launched.page.getByRole('listbox')
      await expect(slashMenu).toBeVisible()
      await expect(slashMenu.getByRole('option', { name: /Mermaid/u })).toBeVisible()
      await launched.page.keyboard.press('Enter')
      await expect(launched.page.getByRole('button', { name: 'OK', exact: true })).toBeVisible()
      await launched.page.getByRole('button', { name: 'Add Mermaid source' }).click()
      await launched.page.keyboard.type('flowchart LR')
      await launched.page.keyboard.press('Shift+Enter')
      await launched.page.keyboard.type('A --> B')
      await expect(launched.page.locator('code[aria-label="Enter Mermaid source"]')).toContainText(
        'flowchart LR'
      )
      await launched.page.getByRole('button', { name: 'OK', exact: true }).dispatchEvent('click')
      await expect(launched.page.getByRole('img', { name: 'Mermaid diagram' })).toBeVisible()
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'creates, edits, isolates, and reloads native inline mathematics',
  scenario('manuscript.native-inline-math', ['@critical', '@packaged']),
  async ({ testRoot }) => {
    const projectName = 'Inline mathematics'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, projectRoot]
    })
    try {
      await createProject(launched.page, projectName)
      const editor = sectionEditor(launched.page)
      await editor.click()
      await launched.page.keyboard.type('Before $E=mc^2$ after')
      await launched.page.keyboard.press('Enter')
      await launched.page.keyboard.type(String.raw`Second \(a+b\) rule`)

      const formulas = launched.page.locator('[data-inline-content-type="math"]')
      await expect(formulas).toHaveCount(2)

      const firstFormula = formulas.first()
      await firstFormula.locator('.bn-preview-container').click()
      await expect(firstFormula.locator('.bn-preview-with-source-popup')).toHaveAttribute(
        'data-open',
        'true'
      )
      await launched.page.keyboard.press('Escape')
      await expect(firstFormula.locator('.bn-preview-with-source-popup')).toHaveAttribute(
        'data-open',
        'false'
      )

      await editor.click()
      await launched.page.keyboard.press('End')
      await launched.page.keyboard.press('Enter')
      await launched.page.keyboard.type('/inline eq')
      const slashMenu = launched.page.getByRole('listbox')
      await expect(slashMenu.getByRole('option', { name: /Inline Equation/u })).toBeVisible()
      await launched.page.keyboard.press('Enter')
      await expect(formulas).toHaveCount(3)
      const slashFormula = formulas.last()
      await slashFormula.locator('.bn-preview-container').click()
      await expect(slashFormula.locator('.bn-preview-with-source-popup')).toHaveAttribute(
        'data-open',
        'true'
      )
      await launched.page.keyboard.type(String.raw`\frac{x}{y}`)
      await launched.page.keyboard.press('Enter')
      await expect(slashFormula.locator('.bn-preview-with-source-popup')).toHaveAttribute(
        'data-open',
        'false'
      )

      await launched.page.keyboard.press('End')
      await launched.page.keyboard.press('Enter')
      await launched.page.keyboard.type(String.raw`Unsafe $\href{https://evil.example}{x}$`)
      await expect(
        launched.page.getByText(
          'Formula or diagram source exceeds its safe size limit or uses a blocked command.'
        )
      ).toBeVisible()
      await expect(formulas).toHaveCount(3)

      await launched.page.keyboard.press('End')
      await launched.page.keyboard.press('Enter')
      await launched.page.keyboard.type(String.raw`Invalid $\badcommand{$`)
      await expect(formulas).toHaveCount(4)
      await launched.page.keyboard.press('ControlOrMeta+z')
      await expect(formulas).toHaveCount(3)
      await launched.page.keyboard.press('ControlOrMeta+Shift+z')
      await expect(formulas).toHaveCount(4)
      const invalidFormula = launched.page.getByRole('button', {
        name: /Invalid equation/u
      })
      await expect(invalidFormula).toBeVisible()
      const invalidMath = invalidFormula.locator(
        'xpath=ancestor::*[@data-inline-content-type="math"][1]'
      )
      await invalidMath.locator('.bn-preview-container').click()
      await expect(invalidMath.locator('.bn-preview-with-source-popup')).toHaveAttribute(
        'data-open',
        'true'
      )
      await launched.page.keyboard.press('ControlOrMeta+a')
      await launched.page.keyboard.type('z^2')
      await launched.page.keyboard.press('Enter')
      await expect(invalidFormula).not.toBeVisible()

      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()

      await pressAppShortcut(launched.page, 'ControlOrMeta+f')
      await launched.page.getByTestId('manuscript-find-input').fill('E=mc^2')
      await expect(launched.page.getByText('0 results', { exact: true })).toBeVisible()
      await launched.page.getByRole('button', { name: 'Close Find' }).click()

      await closeProject(launched.page, true)
      await launched.page.getByRole('button', { name: 'Open project', exact: true }).click()
      await expectActiveProject(launched.page, projectName)
      await expect(launched.page.locator('[data-inline-content-type="math"]')).toHaveCount(4)

      await openAppMenu(launched.page, 'Tools')
      await clickAppMenuItem(launched.page, 'Settings')
      const settings = launched.page.getByRole('dialog', { name: 'Settings' })
      await settings.getByRole('option', { name: 'General', exact: true }).click()
      await settings.getByRole('radio', { name: 'Dark', exact: true }).click()
      await expect
        .poll(() => launched.page.evaluate(() => document.documentElement.dataset.theme))
        .toBe('dark')
      await launched.page.keyboard.press('Escape')
      await expect(settings).not.toBeVisible()
      await expect(formulas.first().locator('.bn-preview-container')).toBeVisible({
        timeout: 30_000
      })
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'finds current manuscript text and preserves exact navigation',
  scenario('manuscript.find-navigation'),
  async ({ testRoot }) => {
    const projectName = 'Find navigation'
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, projectName)
      await launched.page.getByLabel('Section title').fill('Searchable opening')
      await launched.page.getByLabel('Section title').press('Tab')
      await saveEditorText(launched.page, 'Before the exact needle phrase after it.')

      await pressAppShortcut(launched.page, 'ControlOrMeta+f')
      const input = launched.page.getByTestId('manuscript-find-input')
      await expect(input).toBeVisible()
      await input.fill('needle phrase')
      await expect(launched.page.getByText('1 results', { exact: true })).toBeVisible()
      const result = launched.page
        .locator('[data-slot="command-item"]')
        .filter({ hasText: 'needle phrase' })
      await expect(result).toBeVisible()

      const screenshotDirectory = process.env.WRITELLM_CP29_SCREENSHOT_DIR
      if (screenshotDirectory !== undefined) {
        await mkdir(screenshotDirectory, { recursive: true })
        await launched.page.screenshot({
          path: join(screenshotDirectory, 'cp29-find-desktop.png'),
          animations: 'disabled'
        })
      }

      await result.click()
      await expect(launched.page.locator('.writellm-search-match')).toContainText('needle phrase')

      await launched.page.getByRole('button', { name: 'Close Find' }).click()
      await expect(input).not.toBeVisible()
      await expect(launched.page.locator('.writellm-search-match')).toHaveCount(0)

      await pressAppShortcut(launched.page, 'ControlOrMeta+f')
      await expect(input).toBeVisible()
      await launched.page.getByRole('button', { name: 'Replace', exact: true }).click()
      const replacementInput = launched.page.getByLabel('Replace with')
      await expect(replacementInput).toBeFocused()
      await launched.page.keyboard.press('Escape')
      await expect(replacementInput).not.toBeVisible()
      await expect(input).toBeVisible()
      await launched.page.keyboard.press('Escape')
      await expect(input).not.toBeVisible()

      await pressAppShortcut(launched.page, 'ControlOrMeta+f')
      await expect(input).toBeVisible()
      await launched.page.getByRole('button', { name: 'Close Find' }).click()
      await expect(input).not.toBeVisible()
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'previews, selects, and atomically applies a safe manuscript replacement',
  scenario('manuscript.safe-replacement', ['@critical', '@packaged']),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, 'Safe replacement')
      await saveEditorText(launched.page, 'Alpha evidence and Alpha conclusion.')
      await pressAppShortcut(launched.page, 'ControlOrMeta+f')
      await launched.page.getByTestId('manuscript-find-input').fill('Alpha')
      await expect(launched.page.getByText('2 results', { exact: true })).toBeVisible()
      await launched.page.getByRole('button', { name: 'Replace', exact: true }).click()
      const replacementInput = launched.page.getByLabel('Replace with')
      await expect(replacementInput).toBeFocused()
      await replacementInput.fill('Beta')
      await launched.page.getByRole('button', { name: 'Review replacements' }).click()
      await expect(launched.page.getByText('2 eligible · 0 skipped · 1 sections')).toBeVisible()
      await expect(
        launched.page.locator('[role="status"]').filter({ hasText: '2 eligible · 0 skipped' })
      ).toBeFocused()
      const candidates = launched.page.getByRole('checkbox', { name: /Select replacement in/u })
      await expect(candidates).toHaveCount(2)
      await launched.page.getByRole('checkbox', { name: /Select loaded replacements in/u }).click()
      await expect(candidates.nth(0)).toBeChecked()
      await expect(candidates.nth(1)).toBeChecked()

      const screenshotDirectory = process.env.WRITELLM_CP30_SCREENSHOT_DIR
      if (screenshotDirectory !== undefined) {
        await mkdir(screenshotDirectory, { recursive: true })
        await launched.page.screenshot({
          path: join(screenshotDirectory, 'cp30-replacement-review.png'),
          animations: 'disabled'
        })
      }

      await launched.page.getByRole('button', { name: 'Apply 2 replacements in 1 section' }).click()
      await expect(launched.page.getByText('Applied 2 replacements in 1 sections.')).toBeVisible()
      await expect(
        launched.page.getByRole('alert').filter({ hasText: 'Applied 2 replacements' })
      ).toBeFocused()
      await launched.page.getByRole('button', { name: 'Close Find' }).click()
      await expect(sectionEditor(launched.page)).toContainText('Beta evidence and Beta conclusion.')
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'reviews and applies a Main-owned hashed Markdown import plan',
  scenario('manuscript.staged-markdown-import', ['@critical', '@packaged']),
  async ({ testRoot }) => {
    const markdownPath = join(testRoot, '导入 manuscript.md')
    await writeFile(
      markdownPath,
      '# Imported opening\n\nHello **reviewed** import.\n\n# Imported ending\n\nFinal mapped paragraph.'
    )
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, markdownPath]
    })
    try {
      await createProject(launched.page, 'Staged import')
      await launched.page.getByRole('button', { name: 'Section actions' }).click()
      await launched.page.getByRole('menuitem', { name: 'Import manuscript' }).click()

      const dialog = launched.page.getByRole('dialog', { name: 'Review manuscript import' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByText('Imported opening', { exact: true }).first()).toBeVisible()
      await expect(dialog.getByText('Imported ending', { exact: true })).toBeVisible()
      await expect(dialog.getByText(/Hello reviewed import/u)).toBeVisible()
      await expect(dialog.getByText(/Nothing in the manuscript changes/u)).toBeVisible()

      const screenshotDirectory = process.env.WRITELLM_CP36_SCREENSHOT_DIR
      if (screenshotDirectory !== undefined) {
        await mkdir(screenshotDirectory, { recursive: true })
        await launched.page.screenshot({
          path: join(screenshotDirectory, 'cp36-import-plan.png'),
          animations: 'disabled'
        })
      }

      await dialog.getByRole('button', { name: 'Apply reviewed import' }).click()
      await expect(dialog).not.toBeVisible()
      const imported = launched.page.getByTestId(/^outline-section-/).filter({
        hasText: 'Imported ending'
      })
      await expect(imported).toBeVisible()
      await imported.click()
      await expect(sectionEditor(launched.page)).toContainText('Final mapped paragraph.')
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'isolates, reviews, applies, and reopens a single-file LaTeX import',
  scenario('manuscript.staged-latex-import', ['@critical', '@packaged']),
  async ({ testRoot }) => {
    const projectName = 'LaTeX import'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const latexPath = join(testRoot, '多语言 manuscript.tex')
    await writeFile(
      latexPath,
      String.raw`\documentclass{article}
\usepackage{unknown-package}
\title{可编辑研究}
\begin{document}
% retained comment
\chapter{Imported opening}
Hello \textbf{reviewed} import with $x^2$.
\section{Imported evidence}
\begin{equation}E = mc^2\end{equation}
\cite{missing-key}
\end{document}`
    )
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, latexPath, projectRoot]
    })
    try {
      await createProject(launched.page, projectName)
      await launched.page.getByRole('button', { name: 'Section actions' }).click()
      await launched.page.getByRole('menuitem', { name: 'Import manuscript' }).click()

      const dialog = launched.page.getByRole('dialog', { name: 'Review manuscript import' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByText('LATEX', { exact: true })).toBeVisible()
      await expect(dialog.getByText('Imported opening', { exact: true }).first()).toBeVisible()
      await expect(dialog.getByText('Imported evidence', { exact: true })).toBeVisible()
      await expect(dialog.getByText(/missing-key/u)).toBeVisible()

      await dialog.getByRole('button', { name: 'Apply reviewed import' }).click()
      await expect(dialog).not.toBeVisible()
      const opening = launched.page.getByTestId(/^outline-section-/).filter({
        hasText: 'Imported opening'
      })
      await opening.click()
      await expect(launched.page.locator('[data-inline-content-type="math"]')).toHaveCount(1)
      const evidence = launched.page.getByTestId(/^outline-section-/).filter({
        hasText: 'Imported evidence'
      })
      await expect(evidence).toBeVisible()
      await evidence.click()
      await expect(sectionEditor(launched.page)).toContainText('\\cite{missing-key}')

      await closeProject(launched.page, true)
      await launched.page.getByRole('button', { name: 'Open project', exact: true }).click()
      await expectActiveProject(launched.page, projectName)
      const reopenedOpening = launched.page.getByTestId(/^outline-section-/).filter({
        hasText: 'Imported opening'
      })
      await reopenedOpening.click()
      await expect(launched.page.locator('[data-inline-content-type="math"]')).toHaveCount(1)
      const reopenedEvidence = launched.page.getByTestId(/^outline-section-/).filter({
        hasText: 'Imported evidence'
      })
      await reopenedEvidence.click()
      await expect(sectionEditor(launched.page)).toContainText('\\cite{missing-key}')
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'reviews a contained LaTeX project with includes, bibliography, table, and figure',
  scenario('manuscript.staged-latex-project-import', ['@critical', '@packaged']),
  async ({ testRoot }) => {
    const projectName = 'LaTeX project import'
    const sourceRoot = join(testRoot, 'paper-source')
    await mkdir(join(sourceRoot, 'chapters'), { recursive: true })
    await mkdir(join(sourceRoot, 'images'))
    await writeFile(
      join(sourceRoot, 'main.tex'),
      String.raw`\title{完整项目}\begin{document}\input{chapters/results}\end{document}`
    )
    await writeFile(
      join(sourceRoot, 'chapters/results.tex'),
      String.raw`\section{Imported project results}
Evidence from \cite{garcia2025}.
\begin{table}\caption{Measurements}\begin{tabular}{lc}Name & Value \\ Alpha & 2\end{tabular}\end{table}
\begin{figure}\includegraphics{../images/plot.png}\caption{Observed result}\label{fig:plot}\end{figure}`
    )
    await writeFile(
      join(sourceRoot, 'references.bib'),
      '@article{garcia2025,title={Result},author={García, Ana},year={2025}}'
    )
    await writeFile(
      join(sourceRoot, 'images/plot.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64'
      )
    )
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, sourceRoot]
    })
    try {
      await createProject(launched.page, projectName)
      await launched.page.getByRole('button', { name: 'Section actions' }).click()
      await launched.page.getByRole('menuitem', { name: 'Import LaTeX project folder' }).click()

      const dialog = launched.page.getByRole('dialog', { name: 'Review manuscript import' })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByText('LATEX-PROJECT', { exact: true })).toBeVisible()
      await expect(
        dialog.getByText('Imported project results', { exact: true }).first()
      ).toBeVisible()
      await expect(dialog.getByText(/García, 2025/u)).toBeVisible()
      await expect(dialog.getByText('1 registered images', { exact: true })).toBeVisible()

      await dialog.getByRole('button', { name: 'Apply reviewed import' }).click()
      const imported = launched.page.getByTestId(/^outline-section-/).filter({
        hasText: 'Imported project results'
      })
      await imported.click()
      await expect(sectionEditor(launched.page)).toContainText('García, 2025')
      await expect(sectionEditor(launched.page).locator('img')).toHaveCount(1)
      await expect(sectionEditor(launched.page)).toContainText('Alpha')
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'keeps writing rules independent and omits removed review entry points',
  scenario('writing-rules.independent-workspace'),
  async ({ testRoot }) => {
    const projectName = 'Writing rules'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, projectRoot]
    })
    try {
      await createProject(launched.page, projectName)
      await expect(launched.page.getByRole('button', { name: /Review Center/u })).toHaveCount(0)
      await launched.page.getByRole('button', { name: 'Section actions' }).click()
      await expect(launched.page.getByRole('menuitem', { name: 'Add note or TODO' })).toHaveCount(0)
      await launched.page.keyboard.press('Escape')

      await launched.page.getByRole('button', { name: 'Writing rules', exact: true }).click()
      const rules = launched.page.getByTestId('writing-rules-panel')
      await expect(rules).toBeVisible()
      await rules.getByLabel('New rule').fill('Translate LLM consistently.')
      await rules.getByRole('button', { name: 'Advanced terminology fields' }).click()
      await rules.getByLabel('Category').first().click()
      await launched.page.getByRole('option', { name: 'translation', exact: true }).click()
      await rules.getByLabel('Preferred form').first().fill('大型语言模型')
      await rules.getByLabel('Discouraged forms').first().fill('大语言模型')
      await rules.getByRole('button', { name: 'Add rule', exact: true }).click()
      await expect(rules.getByText('Translate LLM consistently.', { exact: true })).toBeVisible()
      await expect(rules.getByRole('switch', { name: 'Deactivate rule' })).toBeChecked()

      await closeProject(launched.page, true)
      await launched.page.getByRole('button', { name: 'Open project', exact: true }).click()
      // Reopen restores the selected tool. Outline's project header can remain hidden.
      await expect
        .poll(
          async () =>
            (await launched.page.evaluate(() => window.desktop.projects.lifecycle())).activeProject
              ?.displayName
        )
        .toBe(projectName)
      await expect(launched.page.getByTestId('workbench-status-bar')).toBeVisible()
      await launched.page.getByRole('button', { name: 'Writing rules', exact: true }).click()
      await expect(
        launched.page
          .getByTestId('writing-rules-panel')
          .getByText('Translate LLM consistently.', { exact: true })
      ).toBeVisible()
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'edits a brief and nested outline, reorders sections, previews, and reopens identically',
  scenario('manuscript.workspace-survives-reopen', ['@packaged']),
  async ({ testRoot }) => {
    test.setTimeout(180_000)
    const projectName = 'Writing workspace'
    const manuscriptTitle =
      'From Intent to Control: Language Models for Edge–Cloud Orchestration—Problem Space, Agency, Assurance, and Evidence'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, projectRoot]
    })
    let relaunched: typeof launched | undefined

    try {
      await createProject(launched.page, projectName)

      const browserWindow = await launched.app.browserWindow(launched.page)
      await browserWindow.evaluate((window) => {
        window.unmaximize()
        window.setContentSize(900, 800)
      })
      await expect.poll(() => launched.page.evaluate(() => window.innerWidth)).toBe(900)
      const outlineButton = launched.page.getByRole('button', {
        name: 'Edit outline',
        exact: true
      })
      await expect(outlineButton).toBeVisible()
      await expect(launched.page.getByTestId('workbench-status-bar')).toBeVisible()

      await launched.page.getByRole('button', { name: 'Brief', exact: true }).click()
      const brief = launched.page.getByRole('dialog', { name: 'Manuscript brief' })
      await brief.getByLabel('Title').fill(manuscriptTitle)
      await brief.getByLabel('Purpose').fill('A durable multi-section writing workflow.')
      await brief.getByLabel('Audience').fill('Researchers')
      await brief.getByRole('button', { name: 'Save brief' }).click()
      await expect(brief.getByText('Saved', { exact: true })).toBeVisible()
      await brief.getByRole('button', { name: 'Close', exact: true }).first().click()
      await expect(brief).not.toBeVisible()
      await expectBriefTitle(launched.page, manuscriptTitle)

      await launched.page.getByLabel('Section title').fill('Introduction')
      await launched.page.getByLabel('Section title').press('Tab')
      await expect(launched.page.getByText('Introduction', { exact: true }).first()).toBeVisible()
      await saveEditorText(launched.page, 'Opening evidence')

      await createSection(launched.page, 'Conclusion')
      await saveEditorText(launched.page, 'Final synthesis')
      await moveSectionUp(launched.page, 'Conclusion')

      await createSection(launched.page, 'Background', 'Introduction')
      await saveEditorText(launched.page, 'Supporting context')
      await expect(launched.page.getByText('Background', { exact: true }).first()).toBeVisible()

      await launched.page.getByRole('button', { name: 'Edit outline', exact: true }).click()
      const outlinePanel = launched.page.getByRole('dialog', { name: 'Outline editor' })
      await expect(outlinePanel).toBeVisible()
      await expect(outlinePanel.getByRole('treeitem')).toHaveCount(3)
      const introductionTreeItem = outlinePanel
        .getByTestId(/^outline-editor-section-/)
        .filter({ hasText: 'Introduction' })
      const introductionTreeButton = introductionTreeItem.locator(
        'button[id^="outline-tree-item-"]'
      )
      await introductionTreeButton.click()
      await introductionTreeButton.press('ArrowUp')
      await expect(outlinePanel.getByRole('treeitem').first()).toHaveAttribute(
        'aria-selected',
        'true'
      )
      await launched.page.keyboard.press('ArrowDown')
      await expect(introductionTreeItem).toHaveAttribute('aria-selected', 'true')
      await expect(launched.page.getByLabel('Section title')).toHaveValue('Background')
      await outlinePanel.getByLabel('Section objective').fill('Frame the opening evidence.')
      await outlinePanel.getByRole('radio', { name: 'Drafting', exact: true }).click()
      await expect(outlinePanel.getByTestId('outline-save-state')).toHaveText('Saved')
      await outlinePanel.getByLabel('Section objective').press('Tab')
      await expect(outlinePanel.getByTestId('outline-save-state')).toHaveText('Saved')
      await expect(introductionTreeItem).toContainText('Drafting')
      await expect(outlinePanel.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled()

      const conclusionTreeItem = outlinePanel
        .getByTestId(/^outline-editor-section-/)
        .filter({ hasText: 'Conclusion' })
      await conclusionTreeItem.locator('button[id^="outline-tree-item-"]').click()
      await outlinePanel.getByRole('radio', { name: 'Completed', exact: true }).click()
      await expect(outlinePanel.getByTestId('outline-save-state')).toHaveText('Saved')

      await expect(
        outlinePanel.getByRole('button', { name: 'Preview all', exact: true })
      ).toHaveCount(0)
      await outlinePanel.getByRole('button', { name: 'Done', exact: true }).click()
      await expect(outlinePanel).not.toBeVisible()
      await sectionEditor(launched.page).click()
      await launched.page.keyboard.press('End')
      await launched.page.keyboard.type(' Preview flush draft')
      await launched.page.getByRole('button', { name: 'Preview', exact: true }).click()
      const previewWorkspace = launched.page.getByTestId('manuscript-preview-workspace')
      const previewScroll = launched.page.getByTestId('whole-manuscript-preview-scroll')
      const preview = launched.page.getByTestId('whole-manuscript-preview')
      await expect(previewWorkspace).toBeVisible()
      await expect(launched.page.getByRole('dialog')).toHaveCount(0)
      await expect(preview).toBeVisible()
      await expect(preview.getByRole('heading', { name: 'Conclusion' })).toBeVisible()
      const previewText = await preview.textContent()
      expect(previewText?.indexOf('Conclusion')).toBeLessThan(
        previewText?.indexOf('Introduction') ?? 0
      )
      expect(previewText).toContain('Opening evidence')
      expect(previewText).toContain('Final synthesis')
      expect(previewText).toContain('Supporting context')
      expect(previewText).toContain('Preview flush draft')
      expect(previewText).not.toContain('Frame the opening evidence.')

      await previewWorkspace.getByRole('button', { name: 'Brief preview', exact: true }).click()
      const metadataPreview = previewWorkspace.getByTestId('metadata-preview')
      await expect(metadataPreview).toContainText(manuscriptTitle)
      await expect(metadataPreview.locator('dt')).toHaveCount(10)
      await previewWorkspace.getByRole('button', { name: 'Copy all', exact: true }).click()
      await expect
        .poll(() => launched.app.evaluate(({ clipboard }) => clipboard.readText()))
        .toContain(`Title:\n${manuscriptTitle}`)
      await expect(
        previewWorkspace.getByRole('button', { name: 'Copied', exact: true })
      ).toBeVisible()
      await previewWorkspace.getByRole('button', { name: 'Outline preview', exact: true }).click()
      await expect(metadataPreview.getByRole('heading')).toHaveText([
        '1 Conclusion',
        '2 Introduction',
        '2.1 Background'
      ])
      await expect(metadataPreview).toContainText('Frame the opening evidence.')
      await expect(metadataPreview).toContainText('Completed')
      await expect(metadataPreview).not.toContainText('Supporting context')
      await launched.page.screenshot({ path: '.cache/verification/outline-preview.png' })
      await launched.page.evaluate(() => {
        const original = navigator.clipboard.writeText.bind(navigator.clipboard)
        navigator.clipboard.writeText = async () => {
          navigator.clipboard.writeText = original
          throw new DOMException('Fixture clipboard unavailable', 'NotAllowedError')
        }
      })
      await previewWorkspace.getByRole('button', { name: 'Copy all', exact: true }).click()
      await expect(previewWorkspace.getByRole('status')).toContainText('Copy failed.')
      await previewWorkspace.getByRole('button', { name: 'Copy all', exact: true }).click()
      await expect
        .poll(() => launched.app.evaluate(({ clipboard }) => clipboard.readText()))
        .toBe(
          '1 Conclusion\n\nObjective:\n\n\nStatus:\nCompleted\n\n2 Introduction\n\nObjective:\nFrame the opening evidence.\n\nStatus:\nDrafting\n\n2.1 Background\n\nObjective:\n\n\nStatus:\nPlanned'
        )
      await previewWorkspace.getByRole('button', { name: 'Refresh', exact: true }).click()
      await expect(metadataPreview).toContainText('Frame the opening evidence.')
      await expect
        .poll(() =>
          metadataPreview.evaluate((element) => element.scrollWidth <= element.clientWidth)
        )
        .toBe(true)
      await previewWorkspace.getByRole('button', { name: 'Markdown preview', exact: true }).click()
      await expect(preview).toContainText('Preview flush draft')

      await expect
        .poll(() =>
          previewWorkspace.evaluate((element) => {
            const bounds = element.getBoundingClientRect()
            return (
              bounds.left >= 0 &&
              bounds.right <= window.innerWidth &&
              bounds.top >= 0 &&
              bounds.bottom <= window.innerHeight &&
              element.scrollWidth <= element.clientWidth
            )
          })
        )
        .toBe(true)
      await expect
        .poll(() => previewScroll.evaluate((element) => element.scrollWidth <= element.clientWidth))
        .toBe(true)
      await expect
        .poll(() => preview.evaluate((element) => element.scrollWidth <= element.clientWidth))
        .toBe(true)
      await launched.page.keyboard.press('Escape')
      await expect(preview).toBeVisible()
      await expect(
        launched.page.getByRole('button', { name: 'Preview', exact: true })
      ).toHaveAttribute('data-active', 'true')
      await launched.page.getByRole('button', { name: 'Manuscript', exact: true }).click()
      await expect(launched.page.getByLabel('Section title')).toHaveValue('Background')
      await expect(sectionEditor(launched.page)).toContainText('Preview flush draft')
      await expect(
        launched.page.getByTestId(/^outline-section-/).filter({ hasText: 'Introduction' })
      ).toContainText('Drafting')
      await expect(
        launched.page.getByTestId(/^outline-section-/).filter({ hasText: 'Conclusion' })
      ).toContainText('Completed')

      await closeProject(launched.page, true)
      await expect(launched.page.getByRole('heading', { name: /Open a workspace/ })).toBeVisible()
      await launched.page.getByRole('button', { name: 'Open project' }).click()
      await expectActiveProject(launched.page, projectName)
      await expectBriefTitle(launched.page, manuscriptTitle)
      const outlineSections = launched.page.getByTestId(/^outline-section-/)
      await expect(outlineSections.filter({ hasText: 'Conclusion' })).toBeVisible()
      await expect(outlineSections.filter({ hasText: 'Introduction' })).toBeVisible()
      await expect(outlineSections.filter({ hasText: 'Background' })).toBeVisible()
      await expect(outlineSections.filter({ hasText: 'Introduction' })).toContainText('Drafting')
      await expect(outlineSections.filter({ hasText: 'Conclusion' })).toContainText('Completed')

      await launched.page.getByRole('button', { name: 'Edit outline', exact: true }).click()
      const reopenedOutline = launched.page.getByRole('dialog', { name: 'Outline editor' })
      await reopenedOutline
        .getByTestId(/^outline-editor-section-/)
        .filter({ hasText: 'Introduction' })
        .locator('button[id^="outline-tree-item-"]')
        .click()
      await expect(reopenedOutline.getByLabel('Section objective')).toHaveValue(
        'Frame the opening evidence.'
      )
      await expect(
        reopenedOutline.getByRole('radio', { name: 'Drafting', exact: true })
      ).toHaveAttribute('data-state', 'on')
      await reopenedOutline.getByRole('button', { name: 'Done', exact: true }).click()

      await launched.page.getByRole('button', { name: 'Brief', exact: true }).click()
      const updatedBrief = launched.page.getByRole('dialog', { name: 'Manuscript brief' })
      const longInstructions = `中文\n**literal** <b>plain text</b>\n${'LongContent'.repeat(400)}`
      await updatedBrief.getByLabel('Additional instructions').fill(longInstructions)
      await updatedBrief.getByRole('button', { name: 'Save brief' }).click()
      await expect(updatedBrief.getByText('Saved', { exact: true })).toBeVisible()
      await updatedBrief.getByRole('button', { name: 'Close', exact: true }).first().click()
      await launched.page.getByRole('button', { name: 'Preview', exact: true }).click()
      await expect(preview).toBeVisible()
      await previewWorkspace.getByRole('button', { name: 'Brief preview', exact: true }).click()
      await expect(metadataPreview).toContainText(longInstructions)
      await expect(metadataPreview.locator('b')).toHaveCount(0)
      await previewWorkspace.getByRole('button', { name: 'Copy all', exact: true }).click()
      await expect
        .poll(() => launched.app.evaluate(({ clipboard }) => clipboard.readText()))
        .toContain(`Additional instructions:\n${longInstructions}`)
      await expect
        .poll(() =>
          metadataPreview.evaluate((element) => element.scrollWidth <= element.clientWidth)
        )
        .toBe(true)
      await expect
        .poll(() =>
          launched.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
        )
        .toBe(true)
      await expect
        .poll(() =>
          previewWorkspace.evaluate(
            (element) => element.getBoundingClientRect().right <= window.innerWidth
          )
        )
        .toBe(true)
      await launched.page.screenshot({ path: '.cache/verification/brief-preview.png' })
      await metadataPreview.getByText(longInstructions, { exact: true }).scrollIntoViewIfNeeded()
      await launched.page.screenshot({ path: '.cache/verification/brief-preview-long.png' })
      await previewWorkspace.getByRole('button', { name: 'Outline preview', exact: true }).click()
      await expect(metadataPreview.getByRole('heading')).toHaveText([
        '1 Conclusion',
        '2 Introduction',
        '2.1 Background'
      ])
      await launched.page.getByRole('button', { name: 'Manuscript', exact: true }).click()

      await launched.page
        .getByTestId(/^outline-section-/)
        .filter({ hasText: 'Introduction' })
        .click()
      await expect(sectionEditor(launched.page)).toContainText('Opening evidence')
      await launched.page
        .getByTestId(/^outline-section-/)
        .filter({ hasText: 'Background' })
        .click()
      await expect(sectionEditor(launched.page)).toContainText('Supporting context')

      await launched.page
        .getByTestId(/^outline-section-/)
        .filter({ hasText: 'Introduction' })
        .click()
      await expect(launched.page.getByLabel('Section title')).toHaveValue('Introduction')
      await moveSectionUp(launched.page, 'Introduction')
      await launched.page
        .getByTestId(/^outline-section-/)
        .filter({ hasText: 'Background' })
        .click()
      await launched.page
        .getByTestId(/^outline-section-/)
        .filter({ hasText: 'Introduction' })
        .click()
      const cachedEditor = sectionEditor(launched.page)
      await expect(cachedEditor).toContainText('Opening evidence')
      await cachedEditor.click()
      await launched.page.keyboard.type(' Final flush draft')
      await closeProject(launched.page, true)
      await expect(launched.page.getByRole('heading', { name: /Open a workspace/ })).toBeVisible()
      await launched.page.getByRole('button', { name: `Open ${projectName}`, exact: true }).click()
      await launched.page
        .getByTestId(/^outline-section-/)
        .filter({ hasText: 'Introduction' })
        .click()
      await expect(sectionEditor(launched.page)).toContainText('Final flush draft')
      await expect(launched.page.getByLabel('Section title')).toHaveValue('Introduction')
      await expect(readdir(join(projectRoot, 'manuscript', 'sections'))).resolves.toHaveLength(3)
      await closeProject(launched.page, true)
      await expect(launched.page.getByRole('heading', { name: /Open a workspace/ })).toBeVisible()
      await launched.app.close()
      relaunched = await launchApp({
        userData: join(testRoot, 'relaunch-user-data'),
        dialogPaths: [projectRoot]
      })
      await expect(relaunched.page.getByRole('heading', { name: /Open a workspace/ })).toBeVisible()
      await relaunched.page.getByRole('button', { name: 'Open project' }).click()
      await expectActiveProject(relaunched.page, projectName)
      await expectBriefTitle(relaunched.page, manuscriptTitle)
      await relaunched.page
        .getByTestId(/^outline-section-/)
        .filter({ hasText: 'Introduction' })
        .click()
      await expect(sectionEditor(relaunched.page)).toContainText('Final flush draft')
      await expect(relaunched.page.getByLabel('Section title')).toHaveValue('Introduction')
    } finally {
      if (relaunched === undefined) await launched.app.close()
      else await relaunched.app.close()
    }
  }
)

test(
  'keeps outline metadata drafts through conflicts and enforces deletion guards',
  scenario('manuscript.outline-conflict-preserves-draft'),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, 'Outline conflict')
      await launched.page.getByRole('button', { name: 'Edit outline', exact: true }).click()
      const outline = launched.page.getByRole('dialog', { name: 'Outline editor' })
      await expect(outline.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled()

      await outline.getByRole('button', { name: 'New section', exact: true }).click()
      const create = launched.page.getByRole('dialog', { name: 'Create section' })
      await create.getByLabel('Section title').fill('Temporary leaf')
      await create.getByRole('button', { name: 'Create', exact: true }).click()
      await expect(create).not.toBeVisible()
      await expect(outline.getByRole('treeitem')).toHaveCount(2)
      await outline.getByRole('button', { name: 'Delete', exact: true }).click()
      const confirmation = launched.page.getByRole('alertdialog', { name: 'Delete section?' })
      await confirmation.getByRole('button', { name: 'Delete section', exact: true }).click()
      await expect(confirmation).not.toBeVisible()
      await expect(outline.getByRole('treeitem')).toHaveCount(1)
      await expect(outline.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled()

      // Finish the confirmation's deferred focus restoration before typing a draft.
      await outline.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      )

      const title = outline.getByLabel('Title', { exact: true })
      // Commit a competing write after the UI request captures its base version.
      // This avoids a race with pending workspace refetches after section deletion.
      // Install the interception before typing so an early draft save cannot bypass it.
      await launched.app.evaluate(
        ({ ipcMain }, { updateChannel, workspaceChannel }) => {
          const handlers = (
            ipcMain as unknown as {
              _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>>
            }
          )._invokeHandlers
          const update = handlers.get(updateChannel)
          const workspace = handlers.get(workspaceChannel)
          if (!update || !workspace) throw new Error('Manuscript handler missing')
          let injected = false
          ipcMain.removeHandler(updateChannel)
          ipcMain.handle(updateChannel, async (event, raw) => {
            const input = raw as {
              projectSessionId: string
              update: { sectionId: string; baseOutlineVersion: number; title?: string }
            }
            if (!injected && input.update.title === 'Local outline draft') {
              injected = true
              const current = (await workspace(event, {
                projectSessionId: input.projectSessionId
              })) as { outlineVersion: number }
              await update(event, {
                ...input,
                update: {
                  ...input.update,
                  baseOutlineVersion: current.outlineVersion,
                  title: 'External outline title'
                }
              })
            }
            return update(event, raw)
          })
        },
        {
          updateChannel: IPC_CHANNELS.manuscriptUpdateSection,
          workspaceChannel: IPC_CHANNELS.manuscriptGetWorkspace
        }
      )
      await title.fill('Local outline draft')
      await title.press('Tab')
      await expect(outline.getByText(/Outline changed elsewhere|Changes not saved/)).toBeVisible()
      await expect(title).toHaveValue('Local outline draft')
      const retry = outline.getByRole('button', { name: 'Retry', exact: true })
      if (await retry.isVisible()) {
        await retry.click({ force: true })
      }
      await expect(outline.getByTestId('outline-save-state')).toHaveText('Saved')
      await expect(
        outline.getByTestId(/^outline-editor-section-/).filter({ hasText: 'Local outline draft' })
      ).toBeVisible()
      await outline.getByRole('button', { name: 'Done', exact: true }).click()
      await expect(launched.page.getByLabel('Section title')).toHaveValue('Local outline draft')
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'surfaces a stale section conflict and can reload the canonical revision',
  scenario('manuscript.section-conflict-reloads-canonical'),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, 'Conflict recovery')
      await launched.page.evaluate(async () => {
        const lifecycle = await window.desktop.projects.lifecycle()
        const projectSessionId = lifecycle.activeProject?.projectSessionId
        if (!projectSessionId) throw new Error('Project session missing')
        const workspace = await window.desktop.manuscript.workspace({ projectSessionId })
        const sectionId = workspace.sections[0]?.section.sectionId
        if (!sectionId) throw new Error('Section missing')
        const current = await window.desktop.editor.loadSection({ projectSessionId, sectionId })
        await window.desktop.editor.saveSectionDocument({
          projectSessionId,
          sectionId,
          baseRevisionId: current.revision.sectionRevisionId,
          baseContentHash: current.revision.contentHash,
          document: [
            {
              id: crypto.randomUUID(),
              type: 'paragraph',
              props: {
                backgroundColor: 'default',
                textColor: 'default',
                textAlignment: 'left'
              },
              content: [{ type: 'text', text: 'External canonical update', styles: {} }],
              children: []
            }
          ]
        })
      })

      const editor = sectionEditor(launched.page)
      await editor.click()
      await launched.page.keyboard.type('Local stale draft')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(launched.page.getByText(/This section changed elsewhere/)).toBeVisible()
      await expect(editor).toContainText('Local stale draft')
      await launched.page.getByRole('button', { name: 'Checks', exact: true }).click()
      await expect(launched.page.getByTestId('checks-workspace')).toHaveCount(0)
      await expect(editor).toContainText('Local stale draft')
      await launched.page.getByRole('button', { name: 'Preview', exact: true }).click()
      await expect(launched.page.getByTestId('manuscript-preview-workspace')).toHaveCount(0)
      await expect(editor).toContainText('Local stale draft')
      await launched.page.getByRole('button', { name: 'Reload canonical version' }).click()
      await expect(editor).toContainText('External canonical update')
      await expect(editor).not.toContainText('Local stale draft')
      await editor.click()
      await launched.page.keyboard.press('ControlOrMeta+z')
      await expect(editor).toContainText('External canonical update')
      await expect(editor).not.toContainText('Local stale draft')
      await closeProject(launched.page, true)
      await expect(launched.page.getByRole('heading', { name: /Open a workspace/ })).toBeVisible()
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'wraps long section titles while preserving single-line metadata and keyboard flow',
  scenario('manuscript.section-title-wraps'),
  async ({ testRoot }) => {
    const projectName = 'Adaptive section title'
    const longTitle =
      'Language-Model Agency and Systems Orchestration Across Evidence-Constrained Research Pipelines — 语言模型在复杂研究流程中的自主性、系统编排与证据边界'
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })

    try {
      await createProject(launched.page, projectName)
      const browserWindow = await launched.app.browserWindow(launched.page)
      const title = launched.page.getByLabel('Section title')

      await browserWindow.evaluate((window) => {
        window.unmaximize()
        window.setContentSize(900, 800)
      })
      await expect.poll(() => launched.page.evaluate(() => window.innerWidth)).toBe(900)
      await expect(title).toHaveAttribute('maxlength', '500')
      await expect(title).toHaveValue('Untitled Section')
      await title.fill('Evidence orchestration\n跨语言研究')
      await expect(title).toHaveValue('Evidence orchestration 跨语言研究')

      await title.fill(longTitle)
      const desktopMetrics = await title.evaluate(titleMetrics)
      expect(desktopMetrics.height).toBeGreaterThan(desktopMetrics.lineHeight * 1.5)
      expect(desktopMetrics.scrollWidth).toBeLessThanOrEqual(desktopMetrics.clientWidth + 1)
      expect(desktopMetrics.scrollHeight - desktopMetrics.clientHeight).toBeLessThanOrEqual(8)

      await title.press('Enter')
      await expect(sectionEditor(launched.page)).toBeFocused()

      const sidebarTitle = launched.page
        .getByTestId(/^outline-section-/)
        .getByText(longTitle, { exact: true })
      await expect(sidebarTitle).toBeVisible()
      await expect
        .poll(() =>
          sidebarTitle.evaluate((element) => {
            const style = getComputedStyle(element)
            return {
              overflow: style.overflow,
              textOverflow: style.textOverflow,
              whiteSpace: style.whiteSpace
            }
          })
        )
        .toEqual({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })

      await closeProject(launched.page, true)
      await expect(launched.page.getByRole('heading', { name: /Open a workspace/ })).toBeVisible()
      await launched.page.getByRole('button', { name: `Open ${projectName}`, exact: true }).click()
      await expect(launched.page.locator('textarea#section-title')).toHaveValue(longTitle)
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'creates a project snapshot and restores it into a new project folder',
  scenario('project.snapshot-restore', ['@critical', '@packaged']),
  async ({ testRoot }) => {
    const projectName = 'Snapshot source'
    const snapshotRoot = join(testRoot, 'Snapshot backup')
    const restoredRoot = join(testRoot, 'Snapshot backup.writellm')
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, snapshotRoot, snapshotRoot, testRoot]
    })
    try {
      await createProject(launched.page, projectName)
      await saveEditorText(launched.page, 'Snapshot content')

      await openAppMenu(launched.page, 'Project')
      await clickAppMenuItem(launched.page, 'Create snapshot', false)
      await expect
        .poll(
          async () =>
            readdir(snapshotRoot)
              .then((names) => names.includes('writellm.snapshot.json'))
              .catch(() => false),
          { timeout: 10_000 }
        )
        .toBe(true)

      await closeProject(launched.page, true)
      await openAppMenu(launched.page, 'Project')
      await clickAppMenuItem(launched.page, 'Restore snapshot', false)
      await expectActiveProject(launched.page, 'Snapshot backup')
      await expect(readdir(restoredRoot)).resolves.toContain('writellm.project.json')
      await expect(sectionEditor(launched.page)).toContainText('Snapshot content')
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'saves an independent project copy and opens source and clone sequentially',
  scenario('project.clone-independent', ['@critical', '@packaged']),
  async ({ testRoot }) => {
    const projectName = 'Clone source'
    const sourceRoot = join(testRoot, `${projectName}.writellm`)
    const cloneRoot = join(testRoot, '克隆副本.writellm')
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, cloneRoot]
    })
    try {
      await createProject(launched.page, projectName)
      await saveEditorText(launched.page, 'Independent clone content')
      const sourceManifest = JSON.parse(
        await readFile(join(sourceRoot, 'writellm.project.json'), 'utf8')
      ) as { projectId: string }

      await openAppMenu(launched.page, 'Project')
      await clickAppMenuItem(launched.page, 'Save As independent copy…', false)
      await expectActiveProject(launched.page, '克隆副本')
      await expect(sectionEditor(launched.page)).toContainText('Independent clone content')
      const cloneManifest = JSON.parse(
        await readFile(join(cloneRoot, 'writellm.project.json'), 'utf8')
      ) as { projectId: string }
      expect(cloneManifest.projectId).not.toBe(sourceManifest.projectId)
      await expect(
        readFile(join(cloneRoot, '.writellm', 'history.git', 'HEAD'), 'utf8')
      ).rejects.toMatchObject({ code: 'ENOENT' })
      const historyPrompt = launched.page.getByRole('alertdialog', {
        name: 'Enable version history?'
      })
      await historyPrompt.getByRole('button', { name: 'Not now', exact: true }).click()
      await openAppMenu(launched.page, 'Project')
      await expectAppMenuItem(launched.page, 'Enable version history…', { visible: true })
      await launched.page.keyboard.press('Escape')

      await closeProject(launched.page, true)

      await launched.page.getByRole('button', { name: `Open ${projectName}`, exact: true }).click()
      await expectActiveProject(launched.page, projectName)
      await expect(sectionEditor(launched.page)).toContainText('Independent clone content')
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'creates a CJK-ready project from a reviewed built-in template',
  scenario('project.template-built-in', ['@critical', '@packaged']),
  async ({ testRoot }) => {
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await launched.page.getByRole('button', { name: 'Create project', exact: true }).click()
      const dialog = launched.page.getByRole('dialog', { name: 'Create project' })
      await dialog.getByLabel('Project name').fill('模板项目')
      await dialog.getByLabel('Starting template').click()
      await launched.page.getByRole('option', { name: '中文研究报告' }).click()
      await dialog.getByRole('button', { name: 'Choose location' }).click()
      await expectActiveProject(launched.page, '模板项目')
      await expect(
        launched.page.getByTestId(/^outline-section-/).filter({ hasText: '执行摘要' })
      ).toBeVisible()
      await expectBriefTitle(launched.page, '模板项目')
      await expect(sectionEditor(launched.page)).not.toContainText('PRIVATE')
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'extracts a reusable user template without manuscript content or source identity',
  scenario('project.template-user-extraction', ['@critical', '@packaged']),
  async ({ testRoot }) => {
    const sourceRoot = join(testRoot, 'Template source.writellm')
    const targetRoot = join(testRoot, 'Template target.writellm')
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, testRoot]
    })
    try {
      await createProject(launched.page, 'Template source')
      await saveEditorText(launched.page, 'PRIVATE SOURCE MANUSCRIPT BODY')
      const sourceManifest = JSON.parse(
        await readFile(join(sourceRoot, 'writellm.project.json'), 'utf8')
      ) as { projectId: string }

      await openAppMenu(launched.page, 'Project')
      await clickAppMenuItem(launched.page, 'Save as reusable template…', false)
      const save = launched.page.getByRole('dialog', { name: 'Save reusable project template' })
      await expect(save.getByText('Manuscript bodies and citations', { exact: true })).toBeVisible()
      await save.getByLabel('Template name').fill('My reusable template')
      await save.getByLabel('Description').fill('Reusable structure only')
      await save.getByRole('button', { name: 'Save template', exact: true }).click()
      await expect(save).not.toBeVisible()

      await closeProject(launched.page, true)
      await rm(sourceRoot, { recursive: true, force: true })
      await launched.page.getByRole('button', { name: 'Create project', exact: true }).click()
      const create = launched.page.getByRole('dialog', { name: 'Create project' })
      await create.getByLabel('Project name').fill('Template target')
      await create.getByLabel('Starting template').click()
      await launched.page.getByRole('option', { name: /My reusable template/u }).click()
      await create.getByRole('button', { name: 'Choose location' }).click()
      await expectActiveProject(launched.page, 'Template target')
      await expect(sectionEditor(launched.page)).not.toContainText('PRIVATE SOURCE MANUSCRIPT BODY')
      const targetManifest = JSON.parse(
        await readFile(join(targetRoot, 'writellm.project.json'), 'utf8')
      ) as { projectId: string }
      expect(targetManifest.projectId).not.toBe(sourceManifest.projectId)
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'creates and restores named project checkpoints without losing later history',
  scenario('manuscript.checkpoint-restore-preserves-history', ['@packaged']),
  async ({ testRoot }) => {
    const projectName = 'Version history'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, projectName)
      await saveEditorText(launched.page, 'Checkpoint one')

      await openAppMenu(launched.page, 'Project')
      await clickAppMenuItem(launched.page, 'Create checkpoint…')
      const create = launched.page.getByRole('dialog', { name: 'Create checkpoint' })
      await create.getByLabel('Name').fill('First draft')
      await create.getByLabel('Note (optional)').fill('E2E checkpoint')
      await create.getByRole('button', { name: 'Create checkpoint', exact: true }).click()
      await expect(create).not.toBeVisible()

      await saveEditorText(launched.page, ' after checkpoint')
      await openAppMenu(launched.page, 'Project')
      await clickAppMenuItem(launched.page, 'Version history…')
      const history = launched.page.getByRole('dialog', { name: 'Version history' })
      await expect(history.getByText('Uncheckpointed changes', { exact: true })).toBeVisible()
      const firstDraft = history.locator('[data-slot=item]').filter({ hasText: 'First draft' })
      await firstDraft.getByRole('button', { name: 'Restore', exact: true }).click()

      const confirmation = launched.page.getByRole('alertdialog', {
        name: 'Restore this checkpoint?'
      })
      await confirmation.getByRole('button', { name: 'Restore checkpoint', exact: true }).click()
      await expect(confirmation).not.toBeVisible({ timeout: 15_000 })
      await expect(sectionEditor(launched.page)).toContainText('Checkpoint one')
      await expect(sectionEditor(launched.page)).not.toContainText('after checkpoint')

      await openAppMenu(launched.page, 'Project')
      await clickAppMenuItem(launched.page, 'Version history…')
      const restoredHistory = launched.page.getByRole('dialog', { name: 'Version history' })
      await expect(restoredHistory.getByText('Restored First draft', { exact: true })).toBeVisible()
      await expect(
        restoredHistory.getByText('Before restoring First draft', { exact: true })
      ).toBeVisible()
      await expect(readdir(join(projectRoot, '.writellm', 'history.git'))).resolves.toContain(
        'HEAD'
      )
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'imports a durable project-local knowledge original and deduplicates repeated bytes',
  scenario('knowledge.original-survives-reopen'),
  async ({ testRoot }) => {
    const source = join(testRoot, '研究 source.pdf')
    await writeFile(source, '%PDF-1.7\nDurable knowledge source')
    const projectName = 'Knowledge storage'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, projectRoot],
      knowledgeDialogPaths: [source, source]
    })
    try {
      await createProject(launched.page, projectName)
      await launched.page.getByRole('button', { name: 'Knowledge', exact: true }).click()
      const knowledge = launched.page.getByTestId('knowledge-workspace')
      await knowledge.getByTestId('knowledge-upload-button').click()
      await expect
        .poll(
          () =>
            launched.page.evaluate(async () => {
              const projectSessionId = (await window.desktop.projects.lifecycle()).activeProject
                ?.projectSessionId
              if (projectSessionId === undefined) return 0
              const items = await window.desktop.knowledge.list({ projectSessionId })
              return items.filter((item) => item.state === 'stored').length
            }),
          { timeout: 20_000 }
        )
        .toBe(1)
      await expect(knowledge.getByTestId(/^knowledge-file-/)).toHaveCount(1)
      await expect(knowledge.getByText('研究 source.pdf', { exact: true })).toBeVisible()
      const originalNames = await readdir(join(projectRoot, 'knowledge', 'originals', 'sha256'), {
        recursive: true
      })
      expect(originalNames.some((name) => name.endsWith('研究 source.pdf'))).toBe(true)
      await closeProject(launched.page, true)
      await expect
        .poll(
          () =>
            launched.page.evaluate(async () => (await window.desktop.projects.lifecycle()).state),
          { timeout: 30_000 }
        )
        .toBe('closed')
      await launched.page.getByRole('button', { name: 'Open project', exact: true }).click()
      await launched.page.getByRole('button', { name: 'Knowledge', exact: true }).click()
      await expect(
        launched.page.getByTestId('knowledge-workspace').getByText('研究 source.pdf')
      ).toBeVisible()
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'imports every file in a Knowledge batch larger than 50',
  scenario('knowledge.batch-over-50'),
  async ({ testRoot }) => {
    const sources = await Promise.all(
      Array.from({ length: 51 }, async (_, index) => {
        const path = join(testRoot, `batch source ${index}.pdf`)
        await writeFile(path, `%PDF-1.7\nBatch source ${index}`)
        return path
      })
    )
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot],
      knowledgeDialogPaths: sources
    })
    try {
      await createProject(launched.page, 'Knowledge batch over 50')
      await launched.page.getByRole('button', { name: 'Knowledge', exact: true }).click()
      await launched.page.getByTestId('knowledge-upload-button').click()
      await expect
        .poll(
          () =>
            launched.page.evaluate(async () => {
              const projectSessionId = (await window.desktop.projects.lifecycle()).activeProject
                ?.projectSessionId
              if (projectSessionId === undefined) return 0
              return (await window.desktop.knowledge.list({ projectSessionId })).filter(
                (item) => item.state === 'stored'
              ).length
            }),
          { timeout: 30_000 }
        )
        .toBe(51)
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'separates ambiguous and ready Zotero References in the unified review',
  scenario('knowledge.unified-reference-import'),
  async ({ testRoot }) => {
    const bibliographyDirectory = join(testRoot, 'zotero-export')
    await mkdir(bibliographyDirectory)
    const pdfPaths = await Promise.all(
      Array.from({ length: 21 }, async (_, index) => {
        const path = join(bibliographyDirectory, `paper-${index}.pdf`)
        await writeFile(path, `%PDF-1.7\nUnified bibliography attachment ${index}`)
        return path
      })
    )
    const compactPdfPath = join(bibliographyDirectory, 'compact.pdf')
    await writeFile(compactPdfPath, '%PDF-1.7\nCompact bibliography attachment')
    const bibliographyPath = join(bibliographyDirectory, 'library.bib')
    await writeFile(
      bibliographyPath,
      `@article{unified2026,
  title = {A Unified Reference Import},
  author = {Wu, Zhenghao},
  year = {2026},
  journal = {WriteLLM Studies},
  file = {${pdfPaths.map((_, index) => `Paper ${index}:paper-${index}.pdf:application/pdf`).join(';')}}
}

@article{compact2026,
  title = {A Compact Default Import},
  author = {Doe, Jane},
  year = {2026},
  journal = {WriteLLM Studies},
  file = {Compact PDF:compact.pdf:application/pdf}
}`
    )
    const projectName = 'Unified reference import'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, projectRoot],
      bibliographyDialogPath: bibliographyPath
    })
    try {
      await createProject(launched.page, projectName)
      await launched.page.getByRole('button', { name: 'Knowledge', exact: true }).click()
      const knowledge = launched.page.getByTestId('knowledge-workspace')
      await knowledge.getByRole('button', { name: 'Connect Zotero export…' }).click()
      const importDialog = launched.page.getByRole('dialog', {
        name: 'Import references from Zotero'
      })
      await expect(
        importDialog.getByText('A Unified Reference Import', { exact: true })
      ).toBeVisible()
      const reopenImport = async (): Promise<void> => {
        await knowledge.getByRole('button', { name: 'Knowledge actions' }).click()
        await launched.page.getByRole('menuitem', { name: 'Import available references' }).click()
        await expect(importDialog).toBeVisible()
      }
      const includePdf = importDialog.getByLabel('Include one primary PDF when available')
      const compactCandidate = importDialog.getByRole('checkbox', {
        name: /A Compact Default Import/u
      })
      await expect(includePdf).toBeChecked()
      await includePdf.uncheck()
      await compactCandidate.uncheck()
      await importDialog.getByRole('button', { name: 'Cancel' }).click()
      await reopenImport()
      await expect(includePdf).toBeChecked()
      await expect(compactCandidate).toBeChecked()
      await importDialog.getByRole('button', { name: 'Review references and PDFs' }).click()
      await expect(
        launched.page.getByRole('dialog', { name: 'Review references and PDFs' })
      ).toBeVisible()
      const attentionSection = launched.page.getByTestId('reference-import-needs-attention')
      const readySection = launched.page.getByTestId('reference-import-ready')
      await expect(attentionSection.getByText('Needs attention', { exact: true })).toBeVisible()
      await expect(
        attentionSection.getByText('A Unified Reference Import', { exact: true })
      ).toBeVisible()
      await expect(readySection.getByText('Ready to import', { exact: true })).toBeVisible()
      await expect(
        readySection.getByText('A Compact Default Import', { exact: true })
      ).toBeVisible()
      await expect(readySection.getByText('New Reference', { exact: true })).toBeVisible()
      await expect(readySection.getByText(/compact\.pdf ·/u)).toBeVisible()
      await expect(
        readySection.getByLabel(/Primary PDF for A Compact Default Import/u)
      ).toHaveCount(0)
      await readySection.getByRole('button', { name: /Change import settings/u }).click()
      await expect(
        readySection.getByLabel('Primary PDF for A Compact Default Import')
      ).toBeVisible()
      await readySection.getByRole('button', { name: /Hide import settings/u }).click()
      await expect(readySection.getByLabel('Primary PDF for A Compact Default Import')).toHaveCount(
        0
      )
      await attentionSection.getByRole('button', { name: 'Load more attachments' }).click()
      const lastSupplement = launched.page.getByRole('checkbox', { name: /paper-20\.pdf/u })
      await expect(lastSupplement).toBeVisible()
      await lastSupplement.check()
      await launched.page.getByRole('button', { name: 'Back', exact: true }).click()
      await expect(compactCandidate).toBeChecked()
      await importDialog.getByRole('button', { name: 'Review references and PDFs' }).click()
      await expect(attentionSection).toBeVisible()
      await expect(lastSupplement).toHaveCount(0)
      await attentionSection.getByRole('button', { name: 'Load more attachments' }).click()
      await expect(lastSupplement).not.toBeChecked()
      await lastSupplement.check()
      const ambiguousPrimary = attentionSection.getByLabel(
        'Primary PDF for A Unified Reference Import'
      )
      await ambiguousPrimary.click()
      await launched.page.getByRole('option', { name: 'Citation only — no PDF' }).click()
      await expect(lastSupplement).toBeDisabled()
      await expect(lastSupplement).not.toBeChecked()
      await ambiguousPrimary.click()
      await launched.page.getByRole('option', { name: /paper-0\.pdf/u }).click()
      await lastSupplement.check()
      await launched.page.getByRole('button', { name: 'Import 2 references' }).click()
      await expect(launched.page.getByRole('dialog', { name: 'References imported' })).toBeVisible({
        timeout: 20_000
      })
      await launched.page.getByRole('button', { name: 'Done', exact: true }).click()
      await reopenImport()
      await expect(
        importDialog.getByText('No new references are available in this export.')
      ).toBeVisible()
      await expect(
        importDialog.getByRole('button', { name: 'Review references and PDFs' })
      ).toBeDisabled()
      await importDialog.getByRole('button', { name: 'Cancel' }).click()
      await expect
        .poll(async () =>
          launched.page.evaluate(async () => {
            const projectSessionId = (await window.desktop.projects.lifecycle()).activeProject
              ?.projectSessionId
            if (projectSessionId === undefined) return []
            return window.desktop.knowledge.listReferences({ projectSessionId })
          })
        )
        .toMatchObject([
          {
            citationKey: 'compact2026',
            title: 'A Compact Default Import',
            knowledgeItemIds: [expect.any(String)]
          },
          {
            citationKey: 'unified2026',
            title: 'A Unified Reference Import',
            knowledgeItemIds: [expect.any(String), expect.any(String)]
          }
        ])
      const references = await launched.page.evaluate(async () => {
        const projectSessionId = (await window.desktop.projects.lifecycle()).activeProject
          ?.projectSessionId
        return projectSessionId === undefined
          ? []
          : window.desktop.knowledge.listReferences({ projectSessionId })
      })
      expect(references.some((reference) => reference.citationKey.startsWith('doc-'))).toBe(false)

      const sidebar = knowledge.getByTestId('knowledge-sidebar')
      const search = sidebar.getByLabel('Search references')
      const unified = references.find((reference) => reference.citationKey === 'unified2026')
      const compact = references.find((reference) => reference.citationKey === 'compact2026')
      if (!unified || !compact) throw new Error('Imported references missing')
      await expect(sidebar.locator('[data-reference-id]')).toHaveCount(2)
      await sidebar.locator(`[data-reference-id="${compact.referenceId}"]`).click()
      await expect(
        knowledge.getByRole('heading', { name: compact.title, exact: true })
      ).toBeVisible()
      await search.fill('unified')
      await expect(sidebar.locator('[data-reference-id]')).toHaveCount(1)
      await expect(sidebar.getByText('Unlinked files', { exact: true })).toHaveCount(0)
      await expect(
        knowledge.getByRole('heading', { name: compact.title, exact: true })
      ).toBeVisible()
      await sidebar.locator(`[data-reference-id="${unified.referenceId}"]`).click()
      await expect(
        knowledge.getByRole('heading', { name: unified.title, exact: true })
      ).toBeVisible()
      const attachmentsToggle = sidebar.getByRole('button', {
        name: `Show attachments for ${unified.title}`
      })
      await attachmentsToggle.focus()
      await attachmentsToggle.press('Enter')
      const supplement = sidebar.getByTestId(`knowledge-attachment-${unified.knowledgeItemIds[1]}`)
      await expect(supplement).toBeVisible()
      await supplement.click()
      await expect(supplement).toHaveAttribute('aria-pressed', 'true')
      await expect(
        knowledge.getByRole('heading', { name: unified.title, exact: true })
      ).toBeVisible()
      await search.fill('no-matching-paper')
      await expect(sidebar.getByText('No matching references', { exact: true })).toBeVisible()
      await expect(sidebar.getByText('stored', { exact: true })).toHaveCount(0)
      await search.fill('')

      const zone = sidebar.getByTestId('knowledge-drop-zone')
      await expect(zone).toHaveCount(0)
      const textDrag = await launched.page.evaluateHandle(() => {
        const data = new DataTransfer()
        data.setData('text/plain', 'not a file')
        return data
      })
      await sidebar.dispatchEvent('dragenter', { dataTransfer: textDrag })
      await expect(zone).toHaveCount(0)
      await textDrag.dispose()
      const fileDrag = await launched.page.evaluateHandle(() => {
        const data = new DataTransfer()
        data.items.add(new File(['%PDF-1.7'], 'preview.pdf', { type: 'application/pdf' }))
        return data
      })
      await sidebar.dispatchEvent('dragenter', { dataTransfer: fileDrag })
      await expect(zone).toContainText('Drop files to import')
      await search.dispatchEvent('dragenter', { dataTransfer: fileDrag })
      await search.dispatchEvent('dragleave', { dataTransfer: fileDrag })
      await expect(zone).toBeVisible()
      await sidebar.dispatchEvent('dragleave', { dataTransfer: fileDrag })
      await expect(zone).toHaveCount(0)
      await sidebar.dispatchEvent('dragenter', { dataTransfer: fileDrag })
      await launched.page.keyboard.press('Escape')
      await expect(zone).toHaveCount(0)
      await fileDrag.dispose()

      const droppedPath = join(testRoot, 'Dropped source.pdf')
      await writeFile(droppedPath, '%PDF-1.7\nSidebar drag and drop fixture')
      await launched.page.evaluate(() => {
        const input = document.createElement('input')
        input.type = 'file'
        input.id = 'sidebar-drop-fixture'
        input.hidden = true
        document.body.append(input)
      })
      await launched.page.locator('#sidebar-drop-fixture').setInputFiles(droppedPath)
      const nativeDrag = await launched.page.evaluateHandle(() => {
        const input = document.querySelector<HTMLInputElement>('#sidebar-drop-fixture')
        const file = input?.files?.[0]
        if (!file) throw new Error('Drop fixture file missing')
        const data = new DataTransfer()
        data.items.add(file)
        input?.remove()
        return data
      })
      await sidebar.dispatchEvent('dragenter', { dataTransfer: nativeDrag })
      await expect(zone).toBeVisible()
      await sidebar.dispatchEvent('drop', { dataTransfer: nativeDrag })
      await expect(zone).toHaveCount(0)
      await expect(sidebar.locator('[data-reference-id]')).toHaveCount(3)
      await expect
        .poll(() =>
          launched.page.evaluate(async () => {
            const projectSessionId = (await window.desktop.projects.lifecycle()).activeProject
              ?.projectSessionId
            if (!projectSessionId) return 0
            return (await window.desktop.knowledge.list({ projectSessionId })).length
          })
        )
        .toBe(4)
      await nativeDrag.dispose()

      // Dockview embeds this contextual sidebar inside the Knowledge content tab.
      await expect(sidebar).toBeVisible()
      await attachmentsToggle.click()
      await expect(supplement).toBeVisible()
      await launched.page.screenshot({
        path: test.info().outputPath('reference-sidebar-docked.png')
      })
      await expect
        .poll(() => sidebar.evaluate((element) => element.scrollWidth <= element.clientWidth))
        .toBe(true)

      await sidebar.getByRole('button', { name: 'View activity history' }).click()
      const history = launched.page.getByRole('dialog', { name: 'Activity history' })
      await expect(history).toBeVisible()
      await expect(history.getByLabel('Filter activity history')).toBeVisible()
      await launched.page.keyboard.press('Escape')
      await expect(history).not.toBeVisible()

      await supplement.click()
      await knowledge.getByRole('button', { name: 'More file actions', exact: true }).click()
      await launched.page.getByRole('menuitem', { name: 'Delete source', exact: true }).click()
      await expect(supplement).toHaveCount(0)
      await expect(
        sidebar.getByTestId(`knowledge-attachment-${unified.knowledgeItemIds[0]}`)
      ).toHaveAttribute('aria-pressed', 'true')
      await expect(
        knowledge.getByRole('heading', { name: unified.title, exact: true })
      ).toBeVisible()
      await knowledge.getByRole('button', { name: 'More file actions', exact: true }).click()
      await launched.page.getByRole('menuitem', { name: 'Delete source', exact: true }).click()
      await expect(
        knowledge.getByRole('heading', { name: 'Citation details', exact: true })
      ).toBeVisible()
      await expect(sidebar.locator(`[data-reference-id="${unified.referenceId}"]`)).toContainText(
        'Citation only'
      )

      await launched.page.getByRole('button', { name: 'Manuscript', exact: true }).click()
      const editor = sectionEditor(launched.page)
      await editor.click()
      await launched.page.keyboard.type('/cite')
      await launched.page.keyboard.press('Enter')
      const citationSearch = launched.page.getByRole('combobox', { name: 'Search references' })
      await expect(citationSearch).toBeVisible()
      await launched.page.keyboard.press('Escape')
      await expect(citationSearch).not.toBeVisible()
      await expect(editor).toBeFocused()
      await launched.page.keyboard.type('Cancelled ')

      await launched.page.keyboard.type('/cite')
      await launched.page.keyboard.press('Enter')
      await citationSearch.fill('Wu Unified')
      const citationOptions = launched.page.getByRole('option')
      await expect(citationOptions).toHaveCount(1)
      const citationOption = citationOptions.first()
      await expect(citationOption).toContainText('unified2026')
      await expect(citationOption).toContainText('A Unified Reference Import')
      const citationOptionDimensions = await citationOption.evaluate((element) => ({
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight
      }))
      expect(citationOptionDimensions.scrollHeight).toBe(citationOptionDimensions.clientHeight)
      await launched.page.keyboard.press('Enter')
      await expect(citationSearch).not.toBeVisible()
      await expect(editor).toContainText('Cancelled [@unified2026]')
      await launched.page.keyboard.press('ControlOrMeta+z')
      await expect(editor).toContainText('Cancelled ')
      await expect(editor).not.toContainText('[@unified2026]')
      await launched.page.keyboard.press('ControlOrMeta+Shift+z')
      await expect(editor).toContainText('Cancelled [@unified2026]')
      await pressAppShortcut(launched.page, 'ControlOrMeta+s')
      await expect(launched.page.getByText('Saved', { exact: true }).last()).toBeVisible()

      // The first list after reopening must reflect changes made while no watcher was active.
      await closeProject(launched.page, true)
      const updatedTitle = 'A Revised Reference Import'
      const updatedSource = (await readFile(bibliographyPath, 'utf8')).replace(
        unified.title,
        updatedTitle
      )
      await writeFile(bibliographyPath, updatedSource)
      await launched.page.getByRole('button', { name: 'Open project', exact: true }).click()
      await launched.page.getByRole('button', { name: 'Knowledge', exact: true }).click()
      await expect(sidebar.locator(`[data-reference-id="${unified.referenceId}"]`)).toContainText(
        updatedTitle
      )
      await reopenImport()
      await expect(
        importDialog.getByText('No new references are available in this export.')
      ).toBeVisible()
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'renders and reopens project images, Mermaid, and block LaTeX with Markdown export',
  scenario('manuscript.rich-media-reopen-export', ['@packaged']),
  async ({ testRoot }) => {
    // The diagram label carries an onerror payload; Mermaid sanitizes it in an inert document.
    expectBlockedInlineHandlerReports()
    const projectName = 'Rich media workspace'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot, projectRoot]
    })
    try {
      await createProject(launched.page, projectName)
      await launched.page.evaluate(
        async ({ pngBase64, unusedPngBase64 }) => {
          const projectSessionId = (await window.desktop.projects.lifecycle()).activeProject
            ?.projectSessionId
          if (projectSessionId === undefined) throw new Error('Project session missing')
          const workspace = await window.desktop.manuscript.workspace({ projectSessionId })
          const sectionId = workspace.sections[0]?.section.sectionId
          if (sectionId === undefined) throw new Error('Section missing')
          const current = await window.desktop.editor.loadSection({ projectSessionId, sectionId })
          const asset = await window.desktop.editor.uploadAsset({
            projectSessionId,
            originalName: 'pixel.png',
            mimeType: 'image/png',
            dataBase64: pngBase64
          })
          await window.desktop.editor.uploadAsset({
            projectSessionId,
            originalName: 'unused.png',
            mimeType: 'image/png',
            dataBase64: unusedPngBase64
          })
          const saved = await window.desktop.editor.saveSectionDocument({
            projectSessionId,
            sectionId,
            baseRevisionId: current.revision.sectionRevisionId,
            baseContentHash: current.revision.contentHash,
            document: [
              {
                id: 'uploaded-image',
                type: 'image',
                props: {
                  backgroundColor: 'default',
                  textAlignment: 'center',
                  name: 'Uploaded pixel',
                  url: asset.logicalUrl,
                  caption: 'Project asset',
                  altText: 'Uploaded pixel',
                  showPreview: true,
                  previewWidth: 320
                },
                children: []
              },
              {
                id: 'mermaid-diagram',
                type: 'diagram',
                props: {
                  engine: 'mermaid',
                  caption: 'Flow',
                  altText: 'Flow'
                },
                content: [
                  {
                    type: 'text',
                    text: 'flowchart LR\nA["<img src=x onerror=alert(1)>"] --> B[Finish]',
                    styles: {}
                  }
                ],
                children: []
              },
              {
                id: 'display-formula',
                type: 'mathBlock',
                props: {},
                content: [{ type: 'text', text: 'E = mc^2', styles: {} }],
                children: []
              }
            ]
          })
          if (saved.ok === false) throw new Error(saved.error.message)
        },
        {
          pngBase64:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          unusedPngBase64:
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlKAAAAAASUVORK5CYII='
        }
      )
      await launched.page.reload()
      await expectActiveProject(launched.page, projectName)
      const renderedEditor = launched.page.getByTestId('section-editor')
      await expect(renderedEditor.getByRole('img', { name: 'Flow' })).toBeVisible()
      await expect(renderedEditor.getByRole('math')).toBeVisible()
      await launched.page.getByRole('button', { name: 'Images', exact: true }).click()
      const assetWorkspace = launched.page.getByTestId('asset-workspace')
      await expect(assetWorkspace.getByText('pixel.png', { exact: true })).toBeVisible()
      await expect(assetWorkspace.getByText('unused.png', { exact: true })).toBeVisible()
      await expect(assetWorkspace.getByText('1 current reference', { exact: true })).toBeVisible()
      await assetWorkspace.getByRole('button', { name: 'Delete unused.png', exact: true }).click()
      const deleteDialog = launched.page.getByRole('alertdialog', { name: 'Delete unused image?' })
      await deleteDialog.getByRole('button', { name: 'Delete image', exact: true }).click()
      await expect(assetWorkspace.getByText('unused.png', { exact: true })).not.toBeVisible()
      await assetWorkspace
        .getByRole('button', { name: 'Open Untitled Section', exact: true })
        .first()
        .click()
      await expect(renderedEditor.locator('.bn-editor').getByRole('img')).toHaveCount(2)
      await renderedEditor.locator('.bn-preview-container:has(math)').click()
      await expect(renderedEditor.locator('code[aria-label="E = mc^2"]')).toBeVisible()
      await renderedEditor
        .locator('.bn-preview-with-source-popup[data-open="true"]')
        .getByRole('button', { name: 'OK', exact: true })
        .dispatchEvent('click')
      const diagramSourcePreview = renderedEditor.locator(
        '.bn-preview-container:has(img[alt="Flow"])'
      )
      await diagramSourcePreview.evaluate((element) => element.scrollIntoView({ block: 'center' }))
      await diagramSourcePreview.dispatchEvent('click')
      await expect(renderedEditor.locator('code[aria-label="Enter Mermaid source"]')).toContainText(
        'flowchart LR'
      )
      await renderedEditor
        .locator('.bn-preview-with-source-popup[data-open="true"]')
        .getByRole('button', { name: 'OK', exact: true })
        .dispatchEvent('click')
      await renderedEditor.getByRole('button', { name: 'Edit figure metadata' }).click()
      await launched.page.getByLabel('Caption', { exact: true }).fill('Edited project asset')
      await launched.page.getByLabel('Alt text', { exact: true }).fill('Edited uploaded pixel')
      await launched.page.getByRole('button', { name: 'Save metadata', exact: true }).click()
      await expect(renderedEditor.getByRole('img', { name: 'Edited uploaded pixel' })).toBeVisible()
      await expect(launched.page.getByText('Saved', { exact: true }).first()).toBeVisible({
        timeout: 10_000
      })
      const mermaidPreview = await renderedEditor
        .getByRole('img', { name: 'Flow' })
        .getAttribute('src')
      expect(mermaidPreview).not.toBeNull()
      expect(
        await launched.page.evaluate((source) => {
          if (source === null) return null
          const svg = decodeURIComponent(source.slice(source.indexOf(',') + 1))
          const document = new DOMParser().parseFromString(svg, 'image/svg+xml')
          return {
            activeElements: document.querySelectorAll('script,foreignObject,iframe,object,embed')
              .length,
            eventAttributes: document.querySelectorAll('[onload],[onclick],[onerror]').length,
            remoteLinks: document.querySelectorAll('a[href^="http"],[href^="http"],[src]').length
          }
        }, mermaidPreview)
      ).toEqual({ activeElements: 0, eventAttributes: 0, remoteLinks: 0 })

      await openAppMenu(launched.page, 'Tools')
      await clickAppMenuItem(launched.page, 'Settings')
      const settings = launched.page.getByRole('dialog', { name: 'Settings' })
      await settings.getByRole('option', { name: 'General', exact: true }).click()
      await settings.getByRole('radio', { name: 'Dark', exact: true }).click()
      await expect
        .poll(() => launched.page.evaluate(() => document.documentElement.dataset.theme))
        .toBe('dark')
      await launched.page.keyboard.press('Escape')
      await expect(settings).not.toBeVisible()
      await expect
        .poll(() => renderedEditor.getByRole('img', { name: 'Flow' }).getAttribute('src'))
        .not.toBe(mermaidPreview)
      await expect(
        launched.page.getByRole('button', { name: 'Edit outline', exact: true })
      ).toBeVisible()

      await launched.page.getByRole('button', { name: 'Edit outline', exact: true }).click()
      const outline = launched.page.getByRole('dialog', { name: 'Outline editor' })
      await expect(outline.getByRole('button', { name: 'Preview all', exact: true })).toHaveCount(0)
      await outline.getByRole('button', { name: 'Done', exact: true }).click()
      await launched.page.getByRole('button', { name: 'Preview', exact: true }).click()
      const manuscriptPreview = launched.page.getByTestId('whole-manuscript-preview')
      const manuscriptImage = manuscriptPreview.getByRole('img', { name: 'Edited uploaded pixel' })
      await expect(manuscriptPreview).toBeVisible()
      await expect(manuscriptPreview.getByRole('img', { name: 'Mermaid diagram' })).toBeVisible()
      await expect(manuscriptPreview.getByText('Flow', { exact: true })).toBeVisible()
      await expect(manuscriptPreview.getByRole('math')).toBeVisible()
      await expect
        .poll(() =>
          manuscriptImage.evaluate((element) => (element as HTMLImageElement).naturalWidth)
        )
        .toBeGreaterThan(0)
      expect(await manuscriptImage.getAttribute('src')).toMatch(
        /^writellm:\/\/bundle\/project-asset\//
      )
      await launched.page.getByRole('button', { name: 'Manuscript', exact: true }).click()
      await expect(manuscriptPreview).not.toBeVisible()

      await launched.page.getByRole('button', { name: 'Section actions', exact: true }).click()
      await launched.page.getByRole('menuitem', { name: 'Export Markdown', exact: true }).click()
      const exportsDirectory = join(projectRoot, 'manuscript', 'exports')
      await expect
        .poll(
          async () =>
            (await readdir(exportsDirectory)).filter((name) => name.endsWith('.md')).length
        )
        .toBe(1)
      const exportName = (await readdir(exportsDirectory)).find((name) => name.endsWith('.md'))
      if (exportName === undefined) throw new Error('Markdown export missing')
      const markdown = await readFile(join(exportsDirectory, exportName), 'utf8')
      expect(markdown).toContain('```mermaid')
      expect(markdown).toContain('$$\nE = mc^2\n$$')
      expect(markdown).toContain('![Edited uploaded pixel]')
      expect(markdown).toMatch(/\.\.\/assets\/[0-9a-f]{64}\.png/)

      await closeProject(launched.page, true)
      await launched.page.getByRole('button', { name: `Open ${projectName}`, exact: true }).click()
      await expectActiveProject(launched.page, projectName)
      await expect(
        launched.page.getByTestId('section-editor').locator('.bn-editor').getByRole('img')
      ).toHaveCount(2)
      await expect(
        launched.page
          .getByTestId('section-editor')
          .getByRole('img', { name: 'Edited uploaded pixel' })
      ).toBeVisible()
      expect(
        await launched.page.evaluate(async () => {
          const projectSessionId = (await window.desktop.projects.lifecycle()).activeProject
            ?.projectSessionId
          if (projectSessionId === undefined) throw new Error('Project session missing')
          const workspace = await window.desktop.manuscript.workspace({ projectSessionId })
          const sectionId = workspace.sections[0]?.section.sectionId
          if (sectionId === undefined) throw new Error('Section missing')
          const loaded = await window.desktop.editor.loadSection({ projectSessionId, sectionId })
          const image = loaded.revision.content.find((block) => block.type === 'image')
          if (image?.type !== 'image') throw new Error('Image block missing')
          return {
            altText: image.props.altText,
            caption: image.props.caption,
            figureId: image.props.figureId
          }
        })
      ).toEqual({
        altText: 'Edited uploaded pixel',
        caption: 'Edited project asset',
        figureId: expect.stringMatching(/^figure:/)
      })
      await expect(launched.page.getByTestId('section-editor').getByRole('math')).toBeVisible()
    } finally {
      await launched.app.close()
    }
  }
)

test(
  'switches citation display, filters counts, renumbers references, and exports global markers',
  scenario('manuscript.citation-display-references-export'),
  async ({ testRoot }) => {
    const projectName = 'Citation display'
    const projectRoot = join(testRoot, `${projectName}.writellm`)
    const launched = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(launched.page, projectName)
      const ids = await launched.page.evaluate(async () => {
        const projectSessionId = (await window.desktop.projects.lifecycle()).activeProject
          ?.projectSessionId
        if (projectSessionId === undefined) throw new Error('Project session missing')
        const initial = await window.desktop.manuscript.workspace({ projectSessionId })
        const first = initial.sections[0]
        if (first === undefined) throw new Error('Initial section missing')
        const firstCurrent = await window.desktop.editor.loadSection({
          projectSessionId,
          sectionId: first.section.sectionId
        })
        const firstSaved = await window.desktop.editor.saveSectionDocument({
          projectSessionId,
          sectionId: first.section.sectionId,
          baseRevisionId: firstCurrent.revision.sectionRevisionId,
          baseContentHash: firstCurrent.revision.contentHash,
          document: [
            {
              id: crypto.randomUUID(),
              type: 'paragraph',
              props: {
                backgroundColor: 'default',
                textColor: 'default',
                textAlignment: 'left'
              },
              content: [
                {
                  type: 'text',
                  text: 'Alpha [Source: Alpha report, p. 1] Omega',
                  styles: {}
                }
              ],
              children: []
            }
          ]
        })
        if (firstSaved.ok === false) throw new Error(firstSaved.error.message)
        const created = await window.desktop.manuscript.createSection({
          projectSessionId,
          create: {
            baseOutlineVersion: initial.outlineVersion,
            parentSectionId: null,
            position: 1,
            title: 'Second',
            objective: null,
            status: 'drafting'
          }
        })
        const second = created.sections.find(
          (item) => item.section.sectionId !== first.section.sectionId
        )
        if (second === undefined) throw new Error('Second section missing')
        const secondCurrent = await window.desktop.editor.loadSection({
          projectSessionId,
          sectionId: second.section.sectionId
        })
        const secondSaved = await window.desktop.editor.saveSectionDocument({
          projectSessionId,
          sectionId: second.section.sectionId,
          baseRevisionId: secondCurrent.revision.sectionRevisionId,
          baseContentHash: secondCurrent.revision.contentHash,
          document: [
            {
              id: crypto.randomUUID(),
              type: 'paragraph',
              props: {
                backgroundColor: 'default',
                textColor: 'default',
                textAlignment: 'left'
              },
              content: [
                { type: 'text', text: 'Beta [Source: Beta report] Gamma ', styles: {} },
                { type: 'text', text: '【来源：Alpha report，第 9 页】', styles: { italic: true } }
              ],
              children: []
            }
          ]
        })
        if (secondSaved.ok === false) throw new Error(secondSaved.error.message)
        return {
          projectSessionId,
          firstSectionId: first.section.sectionId,
          secondSectionId: second.section.sectionId
        }
      })
      await launched.page.reload()
      await expectActiveProject(launched.page, projectName)

      await expect(
        launched.page.getByTestId(`outline-word-count-${ids.firstSectionId}`)
      ).toHaveText('2')
      await expect(
        launched.page.getByTestId(`outline-word-count-${ids.secondSectionId}`)
      ).toHaveText('2')
      await expect(
        launched.page.getByRole('button', { name: 'Section 2 / Manuscript 4 words', exact: true })
      ).toBeVisible()

      await launched.page.getByRole('button', { name: 'Settings', exact: true }).click()
      const settings = launched.page.getByRole('dialog', { name: 'Settings' })
      await settings.getByRole('option', { name: 'General', exact: true }).click()
      await settings.getByRole('radio', { name: '[1]', exact: true }).click()
      await launched.page.keyboard.press('Escape')
      await expect(
        sectionEditor(launched.page).locator('.writellm-readable-citation-numbered')
      ).toHaveText('[1]')
      const numberedLayout = await sectionEditor(launched.page)
        .locator('.bn-inline-content', { hasText: 'Alpha' })
        .evaluate((paragraph) => {
          const hiddenSource = paragraph.querySelector<HTMLElement>(
            '.writellm-readable-citation-source-hidden'
          )
          const marker = paragraph.querySelector<HTMLElement>(
            '.writellm-readable-citation-numbered'
          )
          if (hiddenSource === null || marker === null) {
            throw new Error('Compact citation geometry missing')
          }
          return {
            paragraphHeight: paragraph.getBoundingClientRect().height,
            hiddenHeight: hiddenSource.getBoundingClientRect().height,
            markerHeight: marker.getBoundingClientRect().height,
            hiddenWhiteSpace: getComputedStyle(hiddenSource).whiteSpace
          }
        })
      expect(numberedLayout.hiddenWhiteSpace).toBe('nowrap')
      expect(numberedLayout.hiddenHeight).toBeLessThanOrEqual(numberedLayout.paragraphHeight)
      expect(numberedLayout.markerHeight).toBeLessThanOrEqual(numberedLayout.paragraphHeight)
      expect(numberedLayout.paragraphHeight).toBeLessThan(64)

      await launched.page.getByRole('button', { name: 'References', exact: true }).click()
      const references = launched.page.locator('[aria-label="Manuscript references"]')
      await expect(references.getByText('Alpha report', { exact: true })).toBeVisible()
      await expect(references.getByText('2 citations', { exact: true })).toBeVisible()
      await references.getByText('Alpha report', { exact: true }).click()
      const unavailable = launched.page.getByRole('dialog', { name: 'Source link unavailable' })
      await expect(unavailable).toContainText('No verifiable source association')
      await launched.page.keyboard.press('Escape')
      await expect(unavailable).not.toBeVisible()

      await launched.page.getByRole('button', { name: 'Manuscript', exact: true }).click()
      await moveSectionUp(launched.page, 'Second')
      await launched.page.getByRole('button', { name: 'Manuscript', exact: true }).click()
      await launched.page.getByTestId(`outline-section-${ids.firstSectionId}`).click()
      await expect(
        sectionEditor(launched.page).locator('.writellm-readable-citation-numbered')
      ).toHaveText('[2]')

      await launched.page.getByRole('button', { name: 'Settings', exact: true }).click()
      await settings.getByRole('option', { name: 'General', exact: true }).click()
      await settings.getByRole('radio', { name: 'Icon', exact: true }).click()
      await launched.page.keyboard.press('Escape')
      const citationIcon = sectionEditor(launched.page).locator('.writellm-readable-citation-icon')
      const iconGeometry = await citationIcon.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const svg = element.querySelector('svg')
        if (svg === null) throw new Error('Citation icon SVG missing')
        const svgBounds = svg.getBoundingClientRect()
        const svgStyle = getComputedStyle(svg)
        return {
          width: bounds.width,
          height: bounds.height,
          display: getComputedStyle(element).display,
          svgWidth: svgBounds.width,
          svgHeight: svgBounds.height,
          svgStroke: svgStyle.stroke,
          parent: element.parentElement?.className ?? null,
          parentWidth: element.parentElement?.getBoundingClientRect().width ?? null
        }
      })
      expect(iconGeometry.width).toBeGreaterThan(0)
      expect(iconGeometry.height).toBeGreaterThan(0)
      expect(iconGeometry.svgWidth).toBe(16)
      expect(iconGeometry.svgHeight).toBe(16)
      expect(iconGeometry.svgStroke).not.toBe('none')
      expect(iconGeometry.svgStroke).not.toBe('rgba(0, 0, 0, 0)')
      await expect(citationIcon.locator('svg')).toHaveCount(1)
      await launched.page.getByRole('button', { name: 'Settings', exact: true }).click()
      await settings.getByRole('option', { name: 'General', exact: true }).click()
      await settings.getByRole('radio', { name: 'Full', exact: true }).click()
      await launched.page.keyboard.press('Escape')
      await expect(sectionEditor(launched.page)).toContainText('[Source: Alpha report, p. 1]')

      await launched.page.getByRole('button', { name: 'Section actions', exact: true }).click()
      await launched.page.getByRole('menuitem', { name: 'Export Markdown', exact: true }).click()
      const exportsDirectory = join(projectRoot, 'manuscript', 'exports')
      await expect
        .poll(async () => (await readdir(exportsDirectory)).filter((name) => name.endsWith('.md')))
        .toHaveLength(1)
      const exportName = (await readdir(exportsDirectory)).find((name) => name.endsWith('.md'))
      if (exportName === undefined) throw new Error('Citation Markdown export missing')
      const markdown = await readFile(join(exportsDirectory, exportName), 'utf8')
      expect(markdown).toBe('Alpha [2] Omega\n')
      expect(markdown).not.toContain('Alpha report')
      expect(markdown).not.toContain('References')
    } finally {
      await launched.app.close()
    }
  }
)
