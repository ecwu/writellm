import { Transaction } from '@codemirror/state'
import type { EditorView, ViewUpdate } from '@codemirror/view'

export function observeSourceComposition(
  view: Pick<EditorView, 'contentDOM' | 'state' | 'composing' | 'compositionStarted'>,
  onChange: (source: string) => void
) {
  const { contentDOM } = view
  let published = view.state.doc
  let composition: { ending: boolean } | null = null

  const isComposing = () => composition !== null || view.composing || view.compositionStarted
  const publish = () => {
    const doc = view.state.doc
    if (doc.eq(published)) return
    published = doc
    onChange(doc.toString())
  }
  const start = () => {
    composition = { ending: false }
  }
  const end = () => {
    if (composition?.ending) return
    const ending = { ending: true }
    composition = ending
    queueMicrotask(() => {
      if (composition !== ending) return
      composition = null
      if (!isComposing()) publish()
    })
  }
  const keydown = (event: KeyboardEvent) => {
    if (
      (isComposing() || event.isComposing || event.keyCode === 229) &&
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key === 'Enter' || event.key.toLowerCase() === 's')
    ) {
      event.stopImmediatePropagation()
    }
  }

  contentDOM.addEventListener('compositionstart', start, true)
  // CodeMirror's listener queues its final DOM read before this listener runs.
  contentDOM.addEventListener('compositionend', end)
  contentDOM.addEventListener('keydown', keydown, true)

  return {
    isComposing,
    update(update: Pick<ViewUpdate, 'docChanged' | 'transactions'>) {
      if (!update.docChanged) return
      if (update.transactions.some((tr) => tr.annotation(Transaction.remote))) {
        published = view.state.doc
      } else if (!isComposing()) {
        publish()
      }
    },
    destroy() {
      composition = null
      contentDOM.removeEventListener('compositionstart', start, true)
      contentDOM.removeEventListener('compositionend', end)
      contentDOM.removeEventListener('keydown', keydown, true)
    }
  }
}
