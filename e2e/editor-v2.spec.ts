import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import type { V2Request } from '../src/shared/contracts/editor-v2'
import { readFile } from 'node:fs/promises'
import JSZip from 'jszip'
import { closeProject } from './helpers/project'
import {
  openAppMenu,
  clickAppMenuItem,
  expectAppMenuItem,
  pressAppShortcut
} from './application-menu'
import { expect, expectActiveProject, launchApp, scenario, sectionEditor, test } from './fixtures'
import { createProject } from './helpers/project'

async function activeProject(page: Page) {
  return page.evaluate(async () => {
    const { activeProject } = await window.desktop.projects.lifecycle()
    if (!activeProject) throw new Error('Expected an active project')
    return activeProject
  })
}

async function createV2Project(page: Page, name: string) {
  await page.getByRole('button', { name: 'Create project', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Create project' })
  await dialog.getByLabel('Project name').fill(name)
  await dialog.getByRole('combobox', { name: 'Manuscript editor' }).click()
  await page.getByRole('option', { name: 'Editor V2 (PDF and LaTeX)', exact: true }).click()
  await dialog.getByRole('button', { name: 'Choose location' }).click()
  await expectActiveProject(page, name)
  const project = await activeProject(page)
  expect(project.manuscriptFormat).toBe('v2')
  return project
}

async function editorV2(page: Page, projectSessionId: string, request: V2Request) {
  return page.evaluate((input) => window.desktop.editor.editorV2(input), {
    projectSessionId,
    request
  })
}

async function openExport(page: Page) {
  await expect(page.getByRole('button', { name: 'Preview', exact: true })).toHaveCount(0)
  await openAppMenu(page, 'Layout')
  await expectAppMenuItem(page, 'Preview', { visible: false }, true)
  await page.keyboard.press('Escape')
  await openAppMenu(page, 'Project')
  await expectAppMenuItem(page, 'Export…', { enabled: true })
  if (process.platform !== 'darwin')
    await expect(page.getByRole('menuitem', { name: /^Export/ })).toHaveCount(1)
  await clickAppMenuItem(page, 'Export…')
  const dialog = page.getByRole('dialog', { name: 'Export manuscript' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function openSource(page: Page) {
  await page.getByRole('button', { name: 'Source', exact: true }).click()
  const source = page.getByRole('textbox', { name: 'Section source', exact: true })
  await expect(source).toBeVisible()
  return source
}

test(
  'creates an explicit V2 project in the manuscript workspace',
  scenario('editor-v2.create-manuscript'),
  async ({ testRoot }) => {
    const { app, page } = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      const { projectSessionId } = await createV2Project(page, 'LaTeX manuscript')
      await expect(page.getByTestId('workspace-tab-manuscript')).toBeVisible()
      await expect(
        page.getByRole('button', { name: 'Start with Agent', exact: true })
      ).toBeVisible()
      await expect(page.getByTestId(/^workspace-tab-section:/)).toHaveCount(0)
      await expect(sectionEditor(page)).toHaveCount(0)
      await pressAppShortcut(page, 'ControlOrMeta+Shift+e')
      const dialog = page.getByRole('dialog', { name: 'Export manuscript' })
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: 'Close', exact: true }).click()

      expect(await editorV2(page, projectSessionId, { action: 'render' })).toMatchObject({
        status: 'empty'
      })
      await openSource(page)
      const section = await editorV2(page, projectSessionId, { action: 'load' })
      expect(section).toMatchObject({
        sectionId: expect.any(String),
        revisionId: expect.any(String),
        draft: null
      })
    } finally {
      await app.close()
    }
  }
)

test(
  'retains a private V2 source draft when compilation is unavailable and restores it on restart',
  scenario('editor-v2.draft-recovery-without-compiler'),
  async ({ testRoot }) => {
    const name = 'Recoverable LaTeX'
    const draftSource = String.raw`A private correction with \emph{emphasis}.`
    const userData = join(testRoot, 'user-data')
    const first = await launchApp({ userData, dialogPaths: [testRoot] })
    const beforeRestart = await test.step('Submit the draft without a compiler', async () => {
      try {
        const { projectId, projectSessionId } = await createV2Project(first.page, name)
        const source = await openSource(first.page)
        const initial = await editorV2(first.page, projectSessionId, { action: 'load' })
        const { sectionId, revisionId, fragments } = initial
        if (!sectionId || !revisionId) throw new Error('Expected the initial V2 section revision')
        const load = { action: 'load', sectionId } as const

        await source.fill(draftSource)
        await expect
          .poll(async () => (await editorV2(first.page, projectSessionId, load)).draft)
          .toMatchObject({ source: draftSource, baseRevisionId: revisionId })
        await first.page.getByRole('button', { name: 'Re-render', exact: true }).click()
        await expect(
          first.page.getByRole('alert').filter({ hasText: /compil(?:er|ation).*unavailable/i })
        ).toBeVisible()

        const afterSubmission = await editorV2(first.page, projectSessionId, load)
        expect(afterSubmission).toMatchObject({
          revisionId,
          fragments,
          draft: { source: draftSource, baseRevisionId: revisionId }
        })
        await expect(source).toHaveText(draftSource)
        expect(await editorV2(first.page, projectSessionId, { action: 'render' })).toMatchObject({
          status: 'empty'
        })
        return {
          projectId,
          projectSessionId,
          load,
          revisionId,
          fragments,
          draft: afterSubmission.draft
        }
      } finally {
        await first.app.close()
      }
    })

    const reopened = await launchApp({ userData })
    try {
      await reopened.page.getByRole('button', { name: `Open ${name}`, exact: true }).click()
      await expectActiveProject(reopened.page, name)
      const project = await activeProject(reopened.page)
      expect(project).toMatchObject({ projectId: beforeRestart.projectId, manuscriptFormat: 'v2' })
      expect(project.projectSessionId).not.toBe(beforeRestart.projectSessionId)

      const recovered = await editorV2(reopened.page, project.projectSessionId, beforeRestart.load)
      expect(recovered).toMatchObject({
        revisionId: beforeRestart.revisionId,
        fragments: beforeRestart.fragments,
        draft: beforeRestart.draft
      })
      await expect(await openSource(reopened.page)).toHaveText(draftSource)
    } finally {
      await reopened.app.close()
    }
  }
)

test(
  'keeps the default V1 project writable and rejects V2 source writes',
  scenario('editor-v2.v1-isolation'),
  async ({ testRoot }) => {
    const text = 'BlockNote still saves this paragraph.'
    const { app, page } = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    try {
      await createProject(page, 'BlockNote manuscript')
      const project = await activeProject(page)
      expect(project.manuscriptFormat ?? 'v1').toBe('v1')
      const { projectSessionId } = project
      const sectionId = await page.evaluate(async (projectSessionId) => {
        const workspace = await window.desktop.manuscript.workspace({ projectSessionId })
        const section = workspace.sections[0]?.section
        if (!section) throw new Error('Expected a V1 section')
        return section.sectionId
      }, projectSessionId)
      const readRevision = () =>
        page.evaluate(async (input) => (await window.desktop.editor.loadSection(input)).revision, {
          projectSessionId,
          sectionId
        })
      const initial = await readRevision()
      const v2Write = await editorV2(page, projectSessionId, {
        action: 'save',
        sectionId,
        baseRevisionId: initial.sectionRevisionId,
        generation: 0,
        source: 'Unexpected LaTeX draft.'
      })
      expect(v2Write).toMatchObject({ status: 'failed' })
      expect(await readRevision()).toEqual(initial)

      const editor = sectionEditor(page)
      await expect(editor).toBeVisible()
      await expect(page.getByTestId('workspace-tab-manuscript')).toHaveCount(0)
      await editor.click()
      await page.keyboard.insertText(text)
      await pressAppShortcut(page, 'ControlOrMeta+s')
      await expect
        .poll(async () => (await readRevision()).priorRevisionId)
        .toBe(initial.sectionRevisionId)
      const saved = await readRevision()
      expect(saved.contentSchemaVersion).toBe(initial.contentSchemaVersion)
      expect(saved.contentHash).not.toBe(initial.contentHash)
      await expect(editor).toContainText(text)
      await page
        .getByRole('button', { name: 'Copy section as plain text', exact: true })
        .first()
        .click()
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toContain(text)
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      const settings = page.getByRole('dialog', { name: 'Settings' })
      await expect(settings).toBeVisible()
      await expect(settings.getByText('Publication presets', { exact: true })).toHaveCount(0)
      await page.keyboard.press('Escape')
      const dialog = await openExport(page)
      await dialog.getByRole('combobox', { name: 'Format' }).click()
      for (const name of ['PDF', 'Word (.docx)', 'Markdown (.md)']) {
        await expect(page.getByRole('option', { name, exact: true })).toBeVisible()
      }
    } finally {
      await app.close()
    }
  }
)

test(
  'reads accepted LaTeX without a compiler and exports the project layout',
  scenario('editor-v2.reading-and-export'),
  async ({ testRoot }) => {
    const name = 'Reading and export'
    const { app, page } = await launchApp({
      userData: join(testRoot, 'user-data'),
      dialogPaths: [testRoot]
    })
    const zipPath = join(testRoot, 'article.zip')
    const source = 'The accepted text has \\emph{emphasis}.'
    try {
      const { projectSessionId } = await createV2Project(page, name)
      const { revisionId } = await editorV2(page, projectSessionId, { action: 'load' })
      if (!revisionId) throw new Error('Missing initial revision')
      await closeProject(page, true)
      // Seed a previously accepted revision offline. The unqualified host cannot accept new TeX.
      await app.evaluate(
        ({ dialog }, { path, source, revisionId, zipPath }) => {
          const { createRequire } = process.getBuiltinModule('module')
          const Database = createRequire(`${process.cwd()}/package.json`)('better-sqlite3')
          const { createHash, randomUUID } = process.getBuiltinModule('crypto')
          const db = new Database(path, { fileMustExist: true })
          try {
            const json = JSON.stringify([{ fragmentId: randomUUID(), source }])
            const hash = createHash('sha256').update(`v6:${json}`).digest('hex')
            const result = db
              .prepare(
                'UPDATE section_revisions SET content_json=?,content_hash=? WHERE section_revision_id=? AND content_schema_version=6'
              )
              .run(json, hash, revisionId)
            if (result.changes !== 1) throw new Error('Expected one fixture revision')
          } finally {
            db.close()
          }
          dialog.showSaveDialog = async () => ({ canceled: false, filePath: zipPath })
        },
        {
          path: join(testRoot, `${name}.writellm`, '.writellm', 'project.sqlite'),
          source,
          revisionId,
          zipPath
        }
      )
      await page.getByRole('button', { name: `Open ${name}`, exact: true }).click()
      await expectActiveProject(page, name)
      await expect(page.getByText(/Draft reading view.*approximate preview/i)).toBeVisible()
      await expect(page.getByText('emphasis', { exact: true })).toBeVisible()
      await page
        .getByRole('article', { name: 'Draft manuscript' })
        .getByRole('button', { name: 'Copy section as LaTeX', exact: true })
        .click()
      await expect
        .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
        .toContain(source)
      const dialog = await openExport(page)
      await expect(dialog.getByRole('button', { name: 'Export PDF', exact: true })).toBeDisabled()
      await dialog.getByRole('combobox', { name: 'Format' }).click()
      await page.getByRole('option', { name: 'LaTeX Project', exact: true }).click()
      await dialog.getByRole('checkbox', { name: 'Table of contents' }).click()
      const active = await activeProject(page)
      await expect
        .poll(() =>
          page.evaluate(
            (projectSessionId) => window.desktop.manuscript.getLayout({ projectSessionId }),
            active.projectSessionId
          )
        )
        .toMatchObject({ includeTableOfContents: true })
      await dialog.getByRole('button', { name: 'Export LaTeX Project', exact: true }).click()
      await expect(async () => {
        const zip = await JSZip.loadAsync(await readFile(zipPath))
        const sections = zip.file(/^sections\/01-[a-zA-Z0-9_-]+\.tex$/)
        expect(sections).toHaveLength(1)
        expect(await sections[0]?.async('string')).toContain(source)
        expect(await zip.file('main.tex')?.async('string')).toContain('\\tableofcontents')
        const manifest = JSON.parse((await zip.file('manifest.json')?.async('string')) ?? '{}')
        expect(manifest.verified).toBe(false)
        expect(manifest.files.map(({ file }: { file: string }) => file).sort()).toEqual(
          Object.keys(zip.files)
            .filter((file) => file !== 'manifest.json')
            .sort()
        )
        for (const entry of manifest.files) {
          const bytes = await zip.file(entry.file)?.async('nodebuffer')
          if (!bytes) throw new Error('Missing inventory entry')
          expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256)
        }
        expect(Object.keys(zip.files).join(' ')).not.toMatch(/synctex|draft|sqlite/i)
      }).toPass({ timeout: 10000 })
    } finally {
      await app.close()
    }
  }
)
