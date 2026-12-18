import { ChevronDown, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { flushV2Draft } from '../editor-v2/flush'
import { useManuscriptCopy } from './copy-manuscript-text'

interface SectionCopyProps {
  projectSessionId: string
  sectionId: string
  format: 'v1' | 'v2'
  includeDraft?: boolean
}

const formatLabels = { latex: 'LaTeX', plain: 'plain text', markdown: 'Markdown' }
type CopyFormat = keyof typeof formatLabels

export function SectionCopy(props: SectionCopyProps): React.JSX.Element {
  const v2 = props.format === 'v2'
  const includeDraft = v2 && props.includeDraft === true
  const primary = v2 ? 'latex' : 'plain'
  const secondary = v2 ? 'plain' : 'markdown'
  const label = includeDraft ? 'Copy section draft' : 'Copy section'
  const primaryLabel = `${label} as ${formatLabels[primary]}`
  const secondaryLabel = `${label} as ${formatLabels[secondary]}`
  const { copy, copying } = useManuscriptCopy(
    'manuscript.section.copy',
    `${props.projectSessionId}:${props.sectionId}:${includeDraft}`
  )

  const copySection = (format: CopyFormat): void => {
    void copy(async () => {
      if (includeDraft) await flushV2Draft()
      const result = await window.desktop.manuscript.copySection({
        projectSessionId: props.projectSessionId,
        sectionId: props.sectionId,
        format,
        ...(includeDraft ? { includeDraft } : {})
      })
      const source = result.source === 'draft' ? 'Section draft' : 'Section'
      return { text: result.text, success: `${source} copied as ${formatLabels[format]}.` }
    })
  }

  return (
    <div className='flex shrink-0 items-center'>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type='button'
              size='icon-xs'
              variant='ghost'
              aria-label={primaryLabel}
              disabled={copying}
              onClick={() => copySection(primary)}
            >
              <Copy />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{primaryLabel}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type='button'
            size='icon-xs'
            variant='ghost'
            aria-label='More copy formats'
            disabled={copying}
          >
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end'>
          <DropdownMenuItem onSelect={() => copySection(secondary)}>
            {secondaryLabel}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
