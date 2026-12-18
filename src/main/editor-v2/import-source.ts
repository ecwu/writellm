import { lstat, open } from 'node:fs/promises'
import { extname } from 'node:path'
import { BrowserWindow, dialog, type OpenDialogOptions } from 'electron'
import { normalizeTexLineEndings } from '../manuscript/tex-section-content'
import { validateTex } from './assembly'

/** Only a body fragment chosen in Main enters the draft. No imported file becomes a compile input. */
export async function chooseSectionSource(): Promise<string | null> {
  const owner = BrowserWindow.getFocusedWindow()
  const options: OpenDialogOptions = {
    title: 'Append LaTeX to section draft',
    properties: ['openFile'],
    filters: [{ name: 'LaTeX section', extensions: ['tex'] }]
  }
  const selection = owner
    ? await dialog.showOpenDialog(owner, options)
    : await dialog.showOpenDialog(options)
  if (selection.canceled || selection.filePaths.length !== 1) return null
  const path = selection.filePaths[0]
  if (extname(path).toLowerCase() !== '.tex' || !(await lstat(path)).isFile())
    throw new Error('Choose a regular LaTeX file')
  const file = await open(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > 8_000_000) throw new Error('Invalid section source file')
    const bytes = Buffer.alloc(info.size)
    const read = await file.read(bytes, 0, bytes.length, 0)
    if (read.bytesRead !== info.size || (await file.stat()).size !== info.size)
      throw new Error('The selected file changed')
    const source = normalizeTexLineEndings(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    validateTex(source)
    return source
  } finally {
    await file.close()
  }
}
