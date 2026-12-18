import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type {
  V2Passage,
  V2ReadingView,
  V2Request,
  V2Result
} from '../../../../shared/contracts/editor-v2'
import { reportRendererOperationError } from '../../diagnostics'
import { DraftSaveError, SectionDraft } from './draft'
import { registerV2DraftFlush } from './flush'

type Section = {
  draft: SectionDraft
  fragments: NonNullable<V2Result['fragments']>
}

type Preview = V2Result & { digest: string; previewUrl: string }
type Review = {
  proposal: NonNullable<V2Result['proposal']>
  original?: Section
  preview?: Preview
}

const isPreview = (result: V2Result): result is Preview =>
  result.status === 'ready' && !!result.digest && !!result.previewUrl

const errorStatus = (result: V2Result): boolean =>
  ['failed', 'conflict', 'unavailable'].includes(result.status)

export function useManuscript(projectSessionId: string, sectionId: string | undefined) {
  const [section, setSection] = useState<Section>()
  const [sourceOpen, setSourceOpen] = useState(false)
  const [editorVersion, setEditorVersion] = useState(0)
  const [reveal, setReveal] = useState<{ line: number } | { from: number; to: number }>()
  const [preview, setPreview] = useState<Preview>()
  const [review, setReview] = useState<Review>()
  const [candidate, setCandidate] = useState(false)
  const [diagnostic, setDiagnostic] = useState<V2Result>()
  const [choices, setChoices] = useState<{
    pdf: Preview
    version: number
    candidates: NonNullable<V2Result['candidates']>
  }>()
  const [selection, setSelection] = useState<V2Result['selection']>()
  const [saveError, setSaveError] = useState<string>()
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [activity, setActivity] = useState<V2Request['action']>()
  const [stale, setStale] = useState(false)
  const [compilerUnavailable, setCompilerUnavailable] = useState(false)
  const [notice, setNotice] = useState<string>()
  const [reading, setReading] = useState<V2ReadingView>()
  const [readingError, setReadingError] = useState(false)
  const [readingVersion, refreshReading] = useState(0)
  const requestedReadingVersion = useRef(0)
  const [, update] = useState(0)
  const active = useRef<Section | undefined>(undefined)
  const running = useRef(false)
  const mounted = useRef(false)
  const requestedSection = useRef(sectionId)
  requestedSection.current = sectionId
  const loadedSection = useRef<string | undefined | null>(null)
  const pendingRefresh = useRef<{ proposalId?: string } | undefined>(undefined)
  const rebuildPending = useRef(false)
  const initial = useRef(true)
  const selectedPreview = useRef<Preview | undefined>(undefined)
  const readingCurrent = useRef<V2ReadingView | undefined>(undefined)
  const selectionVersion = useRef(0)
  const submitInProgress = useRef(false)
  const editVersion = useRef(0)
  const cancelled = useRef(false)
  const renderActive = useRef(false)

  const call = (request: V2Request): Promise<V2Result> =>
    window.desktop.editor.editorV2({ projectSessionId, request })

  useEffect(() => {
    let active = true
    const isCurrent = () => active && readingVersion === requestedReadingVersion.current
    void window.desktop.editor
      .editorV2({ projectSessionId, request: { action: 'readView' } })
      .then(({ readView, status }) => {
        if (!isCurrent()) return
        readingCurrent.current = readView
        setReading(readView)
        setReadingError(!readView && status !== 'cancelled')
      })
      .catch((err: unknown) => {
        reportRendererOperationError(err, 'editor-v2.read-view')
        if (isCurrent()) setReadingError(true)
      })
    return () => {
      active = false
    }
  }, [projectSessionId, readingVersion])

  function invalidateReading(): void {
    readingCurrent.current = undefined
    clearSelection()
    refreshReading(++requestedReadingVersion.current)
  }

  function readSection(result: V2Result): Section | undefined {
    if (!result.sectionId || !result.revisionId || !result.fragments) return
    const fragments = result.fragments
    const draft = new SectionDraft(
      result.sectionId,
      result.revisionId,
      fragments.map((fragment) => fragment.source).join(''),
      result.draft ?? null,
      async (request) => {
        try {
          return await call(request)
        } catch (err) {
          reportRendererOperationError(err, 'editor-v2.save')
          throw new DraftSaveError('Draft could not be saved.', { cause: err })
        }
      }
    )
    return { draft, fragments }
  }

  function installSection(next: Section | undefined): void {
    active.current = next
    setSection(next)
    setEditorVersion((version) => version + 1)
    setReveal(undefined)
    setChoices(undefined)
    setSelection(undefined)
    selectionVersion.current += 1
  }

  async function flush(flushToken?: string): Promise<void> {
    try {
      await active.current?.draft.flush(flushToken)
      if (!mounted.current) return
      setSaveError(undefined)
      update((version) => version + 1)
    } catch (err) {
      if (!(err instanceof DraftSaveError)) reportRendererOperationError(err, 'editor-v2.flush')
      if (mounted.current)
        setSaveError(err instanceof DraftSaveError ? err.message : 'Draft could not be saved.')
      throw err
    }
  }

  function present(result: V2Result, invalidated: boolean): void {
    if (!mounted.current) return
    if (result.status === 'unavailable') {
      setCompilerUnavailable(true)
    } else if (isPreview(result)) {
      setCompilerUnavailable(
        result.summary?.includes(
          'Showing a saved preview. The offline LaTeX compiler is unavailable.'
        ) ?? false
      )
    }
    if (isPreview(result)) {
      selectionVersion.current += 1
      setChoices(undefined)
      setSelection(undefined)
      setPreview(result)
      setStale(false)
    } else if (result.status === 'empty' || (invalidated && result.status === 'unavailable')) {
      setPreview(undefined)
      setStale(false)
    } else if (invalidated) {
      setStale(true)
    }
    setDiagnostic(errorStatus(result) ? result : undefined)
  }

  async function compile(target?: string): Promise<void> {
    const result = await call({ action: 'render' })
    present(result, true)
    if (mounted.current && target && isPreview(result)) jumpToSection(result, target)
  }

  async function inspectProposal(
    proposalId: string,
    fallback?: NonNullable<V2Result['proposal']>
  ): Promise<void> {
    const result = await call({ action: 'candidate', proposalId })
    if (!mounted.current) return
    const proposal = result.proposal ?? fallback
    if (!proposal) {
      setReview(undefined)
      setCandidate(false)
      if (errorStatus(result)) setDiagnostic(result)
      return
    }
    const original = readSection(await call({ action: 'load', sectionId: proposal.sectionId }))
    if (!mounted.current) return
    const candidatePreview = isPreview(result) ? result : undefined
    setReview({ proposal, original, preview: candidatePreview })
    toggleCandidate(!!candidatePreview)
    if (candidatePreview) jumpToSection(candidatePreview, proposal.sectionId)
    setDiagnostic(errorStatus(result) ? result : undefined)
  }

  function jumpToSection(pdf: Preview | undefined, target: string): void {
    const location = pdf?.pages?.find((entry) => entry.sectionId === target)
    if (location) setPage(Math.max(1, location.page))
  }

  async function load(
    target: string | undefined,
    render: boolean,
    proposalId?: string
  ): Promise<void> {
    const result = await call({ action: 'load', ...(target ? { sectionId: target } : {}) })
    if (!mounted.current || requestedSection.current !== target) return
    if (errorStatus(result)) {
      loadedSection.current = target
      setDiagnostic(result)
      return
    }
    await flush()
    if (!mounted.current || requestedSection.current !== target) return
    const next = readSection(result)
    const previous = active.current?.draft
    const incoming = next?.draft
    if (
      !previous ||
      !incoming ||
      previous.sectionId !== incoming.sectionId ||
      previous.revisionId !== incoming.revisionId
    ) {
      installSection(next)
    }
    loadedSection.current = target
    if (initial.current || previous?.sectionId !== incoming?.sectionId) {
      if (target) jumpToSection(preview, target)
      if (render) await compile(target)
    } else if (render) await compile()
    initial.current = false
    const pending = proposalId ?? result.proposal?.proposalId
    if (pending && !cancelled.current) {
      if (pending !== review?.proposal.proposalId || render) {
        await inspectProposal(
          pending,
          result.proposal?.proposalId === pending ? result.proposal : undefined
        )
      }
    } else if (render) {
      setReview(undefined)
      setCandidate(false)
    }
  }

  async function run(action: V2Request['action'], work: () => Promise<void>): Promise<void> {
    if (running.current || !mounted.current) return
    running.current = true
    renderActive.current = ['load', 'render', 'submit', 'candidate', 'undo'].includes(action)
    cancelled.current = false
    setActivity(action)
    setNotice(undefined)
    try {
      await flush()
      if (mounted.current && !cancelled.current) await work()
    } catch (err) {
      if (action === 'load' && !(err instanceof DraftSaveError))
        loadedSection.current = requestedSection.current
      if (!(err instanceof DraftSaveError)) {
        reportRendererOperationError(err, `editor-v2.${action}`)
        if (mounted.current)
          setDiagnostic({
            status: 'failed',
            message: 'The manuscript operation failed. Try again.'
          })
      }
    } finally {
      running.current = false
      renderActive.current = false
      if (mounted.current) setActivity(undefined)
    }
  }

  const navigate = useEffectEvent((target: string | undefined) => {
    if (activity || saveError || running.current) return
    const refresh = pendingRefresh.current
    const rebuild = rebuildPending.current
    if (!refresh && !rebuild && loadedSection.current === target) return
    void run('load', async () => {
      if (pendingRefresh.current === refresh) pendingRefresh.current = undefined
      rebuildPending.current = false
      await load(target, initial.current || !!refresh || rebuild, refresh?.proposalId)
    })
  })

  const refreshAccepted = useEffectEvent(() => {
    invalidateReading()
    setStale(true)
    if (review) {
      setReview({ ...review, preview: undefined })
      setCandidate(false)
    }
    rebuildPending.current = true
    navigate(requestedSection.current)
  })

  const flushActive = useEffectEvent(flush)
  const cancelOnClose = useEffectEvent(() => {
    if (!mounted.current && renderActive.current) cancel()
  })
  useEffect(() => {
    mounted.current = true
    const unregister = registerV2DraftFlush((token) => flushActive(token))
    function onRefresh(event: Event): void {
      const detail: unknown = event instanceof CustomEvent ? event.detail : undefined
      const proposalId =
        typeof detail === 'object' &&
        detail &&
        'proposalId' in detail &&
        typeof detail.proposalId === 'string'
          ? detail.proposalId
          : undefined
      pendingRefresh.current = { proposalId: proposalId ?? pendingRefresh.current?.proposalId }
      refreshAccepted()
    }
    window.addEventListener('writellm-v2-refresh', onRefresh)
    window.addEventListener('writellm:render', refreshAccepted)
    window.addEventListener('writellm:layout-changed', refreshAccepted)
    return () => {
      mounted.current = false
      unregister()
      window.removeEventListener('writellm-v2-refresh', onRefresh)
      window.removeEventListener('writellm:render', refreshAccepted)
      window.removeEventListener('writellm:layout-changed', refreshAccepted)
      queueMicrotask(cancelOnClose)
    }
  }, [])

  useEffect(() => {
    // A failed navigation stays on the loaded section until the user retries.
    if (!activity && !saveError) navigate(sectionId)
  }, [activity, saveError, sectionId])

  const dirtySource = section?.draft.dirty ? section.draft.source : undefined
  useEffect(() => {
    if (dirtySource === undefined || saveError) return
    const timer = window.setTimeout(() => {
      void flushActive().catch((err: unknown) => {
        if (!(err instanceof DraftSaveError))
          reportRendererOperationError(err, 'editor-v2.autosave')
      })
    }, 350)
    return () => window.clearTimeout(timer)
  }, [dirtySource, saveError])

  function changeSource(text: string): void {
    if (!active.current) return
    active.current.draft.source = text
    editVersion.current += 1
    setChoices(undefined)
    setSelection(undefined)
    selectionVersion.current += 1
    update((version) => version + 1)
    if (submitInProgress.current) save()
  }

  function save(): void {
    void flush().catch((err: unknown) => {
      if (!(err instanceof DraftSaveError)) reportRendererOperationError(err, 'editor-v2.save-now')
    })
  }

  function rerender(): void {
    const draft = active.current?.draft
    if (!draft || !sourceOpen || (!draft.dirty && !draft.saved)) {
      invalidateReading()
      if (initial.current) void run('load', () => load(requestedSection.current, true))
      else void run('render', compile)
      return
    }
    const version = editVersion.current
    void run('submit', async () => {
      if (version !== editVersion.current) {
        setNotice('The draft changed. Re-render to submit the latest edits.')
        return
      }
      if (!draft.saved) return
      const submittedSource = draft.source
      submitInProgress.current = true
      try {
        const result = await call({ action: 'submit', ...draft.identity })
        if (!mounted.current) return
        if (!errorStatus(result) && result.status !== 'cancelled') {
          const next = readSection(result)
          if (next) {
            invalidateReading()
            // Edits started after Main committed belong to the newly accepted base.
            if (draft.source !== submittedSource) next.draft.source = draft.source
            installSection(next)
            save()
          }
        }
        present(result, false)
      } finally {
        submitInProgress.current = false
      }
    })
  }

  function appendTex(): void {
    void run('appendTex', async () => {
      const draft = active.current?.draft
      if (!draft) return
      const result = await call({ action: 'appendTex', ...draft.identity })
      if (!mounted.current || result.status === 'cancelled') return
      if (errorStatus(result)) {
        setDiagnostic(result)
        return
      }
      installSection(readSection(result))
      setDiagnostic(undefined)
    })
  }
  function changeRevision(action: 'discard' | 'undo'): void {
    void run(action, async () => {
      const draft = active.current?.draft
      if (!draft) return
      const result = await call({ action, ...draft.identity })
      if (!mounted.current) return
      if (result.status === 'cancelled') return
      if (errorStatus(result)) {
        setDiagnostic(result)
        return
      }
      const loaded = await call({ action: 'load', sectionId: draft.sectionId })
      if (!mounted.current) return
      if (errorStatus(loaded)) {
        setDiagnostic(loaded)
        return
      }
      if (!draft.dirty) installSection(readSection(loaded))
      if (action === 'undo') {
        invalidateReading()
        if (isPreview(result)) present(result, true)
        else await compile()
      } else {
        setDiagnostic(undefined)
      }
    })
  }

  function decide(action: 'accept' | 'reject' | 'requestChanges', feedback?: string): void {
    const proposal = review?.proposal
    if (!proposal) return
    void run(action, async () => {
      const result = await call({
        action,
        proposalId: proposal.proposalId,
        ...(feedback ? { feedback } : {})
      })
      if (!mounted.current) return
      if (result.status === 'cancelled') return
      if (errorStatus(result) && !result.revisionId) {
        setDiagnostic(result)
        setReview((current) => current && { ...current, preview: undefined })
        setCandidate(false)
        return
      }
      setReview(undefined)
      setCandidate(false)
      setDiagnostic(undefined)
      if (action === 'accept') {
        invalidateReading()
        setStale(true)
        await load(requestedSection.current, false)
        present(result, true)
      }
    })
  }

  const visible = candidate ? review?.preview : preview
  selectedPreview.current = visible
  const selectable = !!visible && !candidate && !stale
  const starter = reading?.sections[0]
  const empty =
    !!reading &&
    !reading.hasUncommittedDrafts &&
    (reading.sections.length === 0 ||
      (reading.sections.length === 1 &&
        starter?.title === 'Untitled Section' &&
        starter.fragments.every(({ source }) => !source.trim()) &&
        !section?.draft.dirty))
  function clearSelection(): void {
    selectionVersion.current += 1
    setChoices(undefined)
    setSelection(undefined)
  }

  function select(text: string, pageNumber: number): void {
    clearSelection()
    const version = selectionVersion.current
    if (!visible || !selectable || !text.trim()) return
    if (text.trim().length > 16000) {
      setDiagnostic({ status: 'conflict', message: 'Select a shorter passage.' })
      return
    }
    const pdf = visible
    void call({ action: 'locate', digest: pdf.digest, page: pageNumber, text: text.trim() })
      .then(async (result) => {
        if (
          version !== selectionVersion.current ||
          pdf !== selectedPreview.current ||
          !mounted.current
        )
          return
        if (result.candidates) {
          setChoices({ pdf, version, candidates: result.candidates })
          setDiagnostic(undefined)
          return
        }
        if (!result.selection) {
          setDiagnostic({
            status: 'conflict',
            message: 'Select a unique passage or choose a section in the outline.'
          })
          return
        }
        await choose(result.selection, pdf, version)
      })
      .catch((err: unknown) => {
        reportRendererOperationError(err, 'editor-v2.locate')
        if (mounted.current && version === selectionVersion.current) {
          setDiagnostic({ status: 'failed', message: 'The selected passage could not be located.' })
        }
      })
  }

  async function choose(
    target: NonNullable<V2Result['selection']>,
    pdf: Preview,
    version: number
  ): Promise<void> {
    await chooseTarget(target, () => pdf === selectedPreview.current, version)
  }

  function selectReading(passage?: V2Passage): void {
    clearSelection()
    const snapshot = readingCurrent.current
    if (!passage || !snapshot || visible) return
    const version = selectionVersion.current
    const { sectionId, revisionId, fragmentId, start, end } = passage
    void chooseTarget(
      { sectionId, revisionId, fragmentId, start, end },
      () => snapshot === readingCurrent.current && !selectedPreview.current,
      version
    ).catch((err: unknown) => {
      reportRendererOperationError(err, 'editor-v2.reading-selection')
      if (mounted.current && version === selectionVersion.current)
        setDiagnostic({ status: 'failed', message: 'Select the passage again.' })
    })
  }

  async function chooseTarget(
    target: NonNullable<V2Result['selection']>,
    isCurrent: () => boolean,
    version: number
  ): Promise<void> {
    const valid = () => version === selectionVersion.current && isCurrent() && mounted.current
    if (!valid()) return

    const current = active.current
    if (
      current?.draft.sectionId !== target.sectionId ||
      current.draft.revisionId !== target.revisionId
    ) {
      if (current?.draft.dirty || running.current) {
        setDiagnostic({
          status: 'conflict',
          message: 'Save the draft, then select the passage again.'
        })
        return
      }
      const loaded = await call({ action: 'load', sectionId: target.sectionId })
      if (
        loaded.revisionId !== target.revisionId ||
        active.current !== current ||
        current?.draft.dirty ||
        running.current
      )
        return
      if (!valid()) return
      installSection(readSection(loaded))
    }
    setChoices(undefined)
    setSelection(target)
    setDiagnostic((previous) => (previous?.status === 'conflict' ? undefined : previous))
  }

  function chooseOccurrence(index: number): void {
    const option = choices?.candidates[index]
    if (!choices || !option) return
    setChoices(undefined)
    const { sectionId, revisionId, fragmentId, start, end } = option
    void choose(
      { sectionId, revisionId, fragmentId, start, end },
      choices.pdf,
      choices.version
    ).catch((err: unknown) => {
      reportRendererOperationError(err, 'editor-v2.choose-occurrence')
      if (mounted.current && choices.version === selectionVersion.current)
        setDiagnostic({ status: 'failed', message: 'Select the passage again.' })
    })
  }

  function cancel(): void {
    cancelled.current = true
    if (loadedSection.current !== requestedSection.current) {
      loadedSection.current = requestedSection.current
    }
    void call({ action: 'cancel' }).catch((err: unknown) => {
      reportRendererOperationError(err, 'editor-v2.cancel')
      if (mounted.current)
        setDiagnostic({ status: 'failed', message: 'Rendering could not be cancelled.' })
    })
  }

  function toggleCandidate(show: boolean): void {
    clearSelection()
    setCandidate(show)
  }

  function discardPdf(url: string): void {
    if (preview?.previewUrl === url) setPreview(undefined)
    if (review?.preview?.previewUrl === url) {
      setReview({ ...review, preview: undefined })
      setCandidate(false)
    }
    clearSelection()
    setDiagnostic({ status: 'failed', message: 'Could not display the PDF preview.' })
  }

  function refreshReview(): void {
    if (review) {
      setReview({ ...review, preview: undefined })
      toggleCandidate(false)
      void run('candidate', async () => {
        await compile()
        if (!cancelled.current && mounted.current) {
          await inspectProposal(review.proposal.proposalId, review.proposal)
        }
      })
    }
  }

  return {
    activity,
    section,
    sourceOpen,
    editorVersion,
    setSourceOpen,
    reveal,
    setReveal,
    visible,
    preview,
    stale,
    compilerUnavailable,
    empty,
    reading,
    readingError,
    review,
    candidate,
    diagnostic,
    candidates: selectable && choices?.pdf === visible ? choices?.candidates : undefined,
    chooseOccurrence,
    selection: selectable || (!visible && readingCurrent.current) ? selection : undefined,
    saveError,
    notice,
    page,
    setPage,
    total,
    setTotal,
    changeSource,
    save,
    rerender,
    appendTex,
    changeRevision,
    decide,
    select,
    selectReading,
    discardPdf,
    clearSelection,
    cancel,
    toggleCandidate,
    refreshReview
  }
}
