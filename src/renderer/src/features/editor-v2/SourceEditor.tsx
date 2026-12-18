import { StreamLanguage } from '@codemirror/language'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { Compartment, EditorState, Transaction } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { basicSetup } from 'codemirror'
import { useEffect, useRef } from 'react'
import { observeSourceComposition } from './composition'

type Reveal = { line: number } | { from: number; to: number }

const sourceTheme = EditorView.theme({
  '&': { height: '100%', color: 'var(--foreground)' },
  '&.cm-focused': { outlineColor: 'var(--ring)' },
  '.cm-scroller': { overflow: 'auto' },
  '.cm-gutters': { backgroundColor: 'var(--background)', color: 'var(--muted-foreground)' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--muted)' },
  '.cm-content': { caretColor: 'var(--foreground)' }
})

export function SourceEditor(props: {
  source: string
  reveal?: Reveal
  readOnly: boolean
  onChange(source: string): void
  onSave(): void
  onSubmit(): void
}): React.JSX.Element {
  const parent = useRef<HTMLDivElement>(null)
  const editor = useRef<{
    view: EditorView
    composition: ReturnType<typeof observeSourceComposition>
  } | null>(null)
  const readOnly = useRef(new Compartment())
  const current = useRef(props)
  current.current = props

  useEffect(() => {
    if (!parent.current) return
    let composition: ReturnType<typeof observeSourceComposition> | undefined
    const view = new EditorView({
      parent: parent.current,
      state: EditorState.create({
        doc: current.current.source,
        extensions: [
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                current.current.onSave()
                return true
              }
            },
            {
              key: 'Mod-Enter',
              run: () => {
                current.current.onSubmit()
                return true
              }
            }
          ]),
          readOnly.current.of(EditorState.readOnly.of(current.current.readOnly)),
          basicSetup,
          StreamLanguage.define(stex),

          sourceTheme,
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': 'Section source', spellcheck: 'false' }),
          EditorView.updateListener.of((update) => composition?.update(update))
        ]
      })
    })
    composition = observeSourceComposition(view, (source) => current.current.onChange(source))
    editor.current = { view, composition }
    view.focus()
    return () => {
      editor.current = null
      composition?.destroy()
      view.destroy()
    }
  }, [])

  useEffect(() => {
    editor.current?.view.dispatch({
      effects: readOnly.current.reconfigure(EditorState.readOnly.of(props.readOnly))
    })
  }, [props.readOnly])

  useEffect(() => {
    const active = editor.current
    if (!active || active.composition.isComposing()) return
    const { view } = active
    if (view.state.doc.toString() === props.source) return
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: props.source },
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)]
    })
  }, [props.source])

  useEffect(() => {
    const view = editor.current?.view
    const reveal = props.reveal
    if (!view || !reveal) return
    const { doc } = view.state
    const range =
      'line' in reveal
        ? { from: doc.line(Math.min(doc.lines, Math.max(1, reveal.line))).from }
        : { from: Math.min(doc.length, reveal.from), to: Math.min(doc.length, reveal.to) }
    view.dispatch({
      selection: { anchor: range.from, head: range.to ?? range.from },
      effects: EditorView.scrollIntoView(range.from, { y: 'center' })
    })
    view.focus()
  }, [props.reveal])

  return <div ref={parent} className='h-full min-h-0 min-w-0 overflow-hidden' />
}
