import { EditorState, Transaction } from '@codemirror/state'
import { describe, expect, it, vi } from 'vitest'
import { observeSourceComposition } from './composition'

function setup(finalSource?: string) {
  const contentDOM = new EventTarget()
  const view = {
    contentDOM: contentDOM as HTMLElement,
    state: EditorState.create({ doc: 'Start ' }),
    composing: false,
    compositionStarted: false
  }
  const onChange = vi.fn<(source: string) => void>()
  const onSave = vi.fn()
  const onSubmit = vi.fn()
  contentDOM.addEventListener('compositionend', () => {
    view.composing = false
    view.compositionStarted = false
    if (finalSource !== undefined) queueMicrotask(() => replace(finalSource))
  })
  const observer = observeSourceComposition(view, onChange)
  // The editor's key handlers run after the capture listener.
  contentDOM.addEventListener('keydown', (event) => {
    const key = (event as KeyboardEvent).key
    if (key === 's') onSave()
    if (key === 'Enter') onSubmit()
  })

  function replace(source: string, remote = false) {
    const transaction = view.state.update({
      changes: { from: 0, to: view.state.doc.length, insert: source },
      annotations: Transaction.remote.of(remote)
    })
    view.state = transaction.state
    observer.update({ docChanged: transaction.docChanged, transactions: [transaction] })
  }
  const fire = (type: 'compositionstart' | 'compositionend') =>
    contentDOM.dispatchEvent(new Event(type))
  const shortcut = (key: 's' | 'Enter', options?: KeyboardEventInit & { keyCode?: number }) =>
    contentDOM.dispatchEvent(
      Object.assign(new Event('keydown', { cancelable: true }), { key, ctrlKey: true }, options)
    )

  return { view, observer, onChange, onSave, onSubmit, replace, fire, shortcut }
}

describe('SourceEditor IME composition', () => {
  it('publishes the final CJK text once after CodeMirror reads the final DOM change', async () => {
    const editor = setup('Start 中文')
    editor.fire('compositionstart')
    editor.replace('Start z')
    editor.view.composing = true
    editor.replace('Start zhong')
    expect(editor.onChange).not.toHaveBeenCalled()

    editor.fire('compositionend')
    editor.fire('compositionend')
    expect(editor.observer.isComposing()).toBe(true)
    expect(editor.onChange).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(editor.onChange.mock.calls).toEqual([['Start 中文']])
    expect(editor.observer.isComposing()).toBe(false)

    editor.replace('Start 中文。')
    expect(editor.onChange.mock.calls).toEqual([['Start 中文'], ['Start 中文。']])
  })

  it('ignores a CodeMirror composing update and publishes nothing for a canceled composition', async () => {
    const editor = setup()
    editor.replace('Refreshed ', true)
    editor.view.composing = true
    editor.replace('Refreshed n')
    editor.replace('Refreshed ')
    editor.fire('compositionend')
    await Promise.resolve()
    expect(editor.onChange).not.toHaveBeenCalled()
  })

  it('blocks save and re-render shortcuts until composition settles', async () => {
    const editor = setup()
    editor.fire('compositionstart')
    expect(editor.shortcut('s')).toBe(true)
    expect(editor.shortcut('Enter')).toBe(true)
    editor.fire('compositionend')
    editor.shortcut('s')
    editor.shortcut('Enter')
    await Promise.resolve()
    editor.shortcut('s', { isComposing: true })
    editor.shortcut('Enter', { keyCode: 229 })
    expect(editor.onSave).not.toHaveBeenCalled()
    expect(editor.onSubmit).not.toHaveBeenCalled()

    editor.shortcut('s')
    editor.shortcut('Enter')
    expect(editor.onSave).toHaveBeenCalledOnce()
    expect(editor.onSubmit).toHaveBeenCalledOnce()
  })

  it('drops a queued composition callback when the editor is destroyed', async () => {
    const editor = setup()
    editor.fire('compositionstart')
    editor.replace('Start 한글')
    editor.fire('compositionend')
    editor.observer.destroy()
    await Promise.resolve()
    expect(editor.onChange).not.toHaveBeenCalled()
  })
})
