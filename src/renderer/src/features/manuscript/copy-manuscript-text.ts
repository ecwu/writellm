import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { reportRendererOperationError } from '../../diagnostics'
import { useProjectSessionGeneration } from '../project/project-session-generation'

export function useManuscriptCopy(source: string, scope?: string) {
  const { begin, isCurrent } = useProjectSessionGeneration(scope)
  const [copying, setCopying] = useState(false)
  const active = useRef(false)

  const copy = async (
    read: () => { text: string; success: string } | Promise<{ text: string; success: string }>
  ): Promise<void> => {
    if (active.current) return
    active.current = true
    setCopying(true)
    const operation = begin()
    try {
      const { text, success } = await read()
      if (!isCurrent(operation)) return
      await navigator.clipboard.writeText(text)
      if (isCurrent(operation)) toast.success(success)
    } catch (err) {
      reportRendererOperationError(err, source)
      if (isCurrent(operation)) toast.error('Copy failed. Try again.')
    } finally {
      active.current = false
      setCopying(false)
    }
  }
  return { copy, copying }
}
