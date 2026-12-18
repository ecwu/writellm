import katex from 'katex'
import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { V2Passage, V2ReadingView } from '../../../../shared/contracts/editor-v2'
import { reportRendererOperationError } from '../../diagnostics'
import { SectionCopy } from '../manuscript/section-copy'
import { resolveProjectAssetUrl } from '../manuscript/project-asset-url'
import {
  projectTexReading,
  type ReadingBlock,
  type ReadingInline,
  type ReadingPosition,
  readingPassage,
  readingSectionAnchor
} from './tex-reading-projection'

export const readingNotice =
  'Draft reading view — approximate preview (not final TeX typesetting). Final PDF export requires an enabled local compiler.'

type Props = {
  projectSessionId: string
  view: V2ReadingView
  sectionId?: string
  onSelect(passage?: V2Passage): void
}

const References = createContext<ReturnType<typeof projectTexReading>['references']>(new Map())
const ProjectSession = createContext('')

function jumpTo(element: HTMLElement | null): void {
  element?.scrollIntoView({ block: 'start' })
}

export function ReadingView({ projectSessionId, view, sectionId, onSelect }: Props) {
  const { sections, references } = useMemo(() => projectTexReading(view), [view])
  const article = useRef<HTMLElement>(null)
  const anchor =
    sectionId && sections.some(({ section }) => section.sectionId === sectionId)
      ? readingSectionAnchor(sectionId)
      : undefined
  useEffect(() => {
    if (anchor) jumpTo(document.getElementById(anchor))
  }, [anchor])

  function readSelection(): void {
    const selection = document.getSelection()
    if (!article.current || !selection || selection.rangeCount !== 1 || selection.isCollapsed) {
      onSelect()
      return
    }
    const range = selection.getRangeAt(0)
    if (
      !article.current.contains(range.startContainer) ||
      !article.current.contains(range.endContainer)
    ) {
      onSelect()
      return
    }
    const from = readingEndpoint(range.startContainer, range.startOffset, false)
    const to = readingEndpoint(range.endContainer, range.endOffset, true)
    onSelect(from && to ? readingPassage(view.sections, from, to) : undefined)
  }

  return (
    <div className='flex min-h-0 flex-1 flex-col'>
      <p className='shrink-0 border-b px-3 py-1 text-sm text-muted-foreground'>{readingNotice}</p>
      <div className='min-h-0 flex-1 overflow-auto bg-muted px-4 py-4'>
        <article
          ref={article}
          aria-label='Draft manuscript'
          className='mx-auto max-w-3xl space-y-7 bg-background px-8 py-8 font-serif leading-relaxed'
          onPointerUp={readSelection}
          onKeyUp={(event) => {
            if (event.shiftKey || event.key === 'Shift') readSelection()
          }}
        >
          <ProjectSession.Provider value={projectSessionId}>
            <References.Provider value={references}>
              {(view.brief.title || view.brief.author) && (
                <header className='space-y-2 text-center'>
                  {view.brief.title && (
                    <h1 className='text-3xl font-semibold'>{view.brief.title}</h1>
                  )}
                  {view.brief.author && <p>{view.brief.author}</p>}
                </header>
              )}
              {view.layout.includeTableOfContents && (
                <nav aria-label='Contents'>
                  <h2 className='mb-2 text-xl font-semibold'>Contents</h2>
                  <ul>
                    {sections.map(({ section, number }) => (
                      <li
                        key={section.sectionId}
                        style={{ paddingInlineStart: `${Math.max(0, section.level - 1)}em` }}
                      >
                        <ReadingLink anchor={readingSectionAnchor(section.sectionId)}>
                          {number} {section.title}
                        </ReadingLink>
                      </li>
                    ))}
                  </ul>
                </nav>
              )}
              {sections.map(({ section, number, blocks }) => {
                const heading = Math.max(2, Math.min(6, section.level + 1))
                const Heading = `h${heading}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
                return (
                  <section
                    key={section.sectionId}
                    id={readingSectionAnchor(section.sectionId)}
                    data-reading-section={section.sectionId}
                    data-reading-revision={section.revisionId}
                    className='space-y-3'
                  >
                    <div className='flex items-start gap-2'>
                      <Heading
                        className={
                          heading === 2 ? 'text-2xl font-semibold' : 'text-lg font-semibold'
                        }
                      >
                        {number} {section.title}
                      </Heading>
                      <SectionCopy
                        projectSessionId={projectSessionId}
                        sectionId={section.sectionId}
                        format='v2'
                      />
                    </div>
                    {blocks ? (
                      <Blocks blocks={blocks} />
                    ) : (
                      <p role='alert'>This section could not be displayed.</p>
                    )}
                  </section>
                )
              })}
              {view.layout.includeReferences && view.bibliography.length > 0 && (
                <section className='space-y-2'>
                  <h2 className='text-xl font-semibold'>References</h2>
                  <ul className='space-y-2'>
                    {view.bibliography.map(({ citationKey, formatted }) => (
                      <li key={citationKey}>{formatted}</li>
                    ))}
                  </ul>
                </section>
              )}
            </References.Provider>
          </ProjectSession.Provider>
        </article>
      </div>
    </div>
  )
}

function readingEndpoint(node: Node, offset: number, end: boolean): ReadingPosition | undefined {
  const element = node.parentElement
  const span = element?.closest<HTMLElement>('[data-reading-start]')
  const section = span?.closest<HTMLElement>('[data-reading-section]')
  const sectionId = section?.dataset.readingSection
  const revisionId = section?.dataset.readingRevision
  if (!span || !sectionId || !revisionId) return
  const start = Number(span.dataset.readingStart)
  const limit = Number(span.dataset.readingEnd)
  if (
    span.dataset.readingExact === 'true' &&
    node.nodeType === Node.TEXT_NODE &&
    element === span
  ) {
    return { offset: Math.min(start + offset, limit), sectionId, revisionId }
  }
  // A rendered citation, glyph or formula only has an exact mapping as a whole.
  return { offset: end ? limit : start, sectionId, revisionId }
}

function ReadingLink({ anchor, children }: { anchor: string; children: React.ReactNode }) {
  return (
    <button
      type='button'
      className='cursor-pointer text-left underline underline-offset-2'
      onClick={() => jumpTo(document.getElementById(anchor))}
    >
      {children}
    </button>
  )
}

function Inlines({ items }: { items: ReadingInline[] }) {
  const references = useContext(References)
  return items.map((item) => {
    const mapping = { 'data-reading-start': item.start, 'data-reading-end': item.end }
    switch (item.kind) {
      case 'text':
        return (
          <span key={item.start} {...mapping} data-reading-exact={item.exact}>
            {item.text}
          </span>
        )
      case 'break':
        return <br key={item.start} />
      case 'style': {
        const Tag = item.tag
        return (
          <Tag key={item.start}>
            <Inlines items={item.children} />
          </Tag>
        )
      }
      case 'math':
        return (
          <span key={item.start} {...mapping}>
            <ReadingMath tex={item.tex} />
          </span>
        )
      case 'reference': {
        const target = references.get(item.key)
        const label = item.parentheses ? `(${target?.number ?? '?'})` : (target?.number ?? '?')
        return (
          <span key={item.start} {...mapping}>
            {target ? <ReadingLink anchor={target.anchor}>{label}</ReadingLink> : label}
          </span>
        )
      }
    }
    return null
  })
}

function ReadingMath({ tex, display = false }: { tex: string; display?: boolean }) {
  const math = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!math.current) return
    try {
      katex.render(tex, math.current, {
        displayMode: display,
        trust: false,
        strict: 'ignore',
        throwOnError: false,
        maxExpand: 100,
        maxSize: 10
      })
    } catch (err) {
      reportRendererOperationError(err, 'editor-v2.reading-math')
      math.current.textContent = tex
    }
  }, [tex, display])
  return <span ref={math} />
}

function Blocks({ blocks }: { blocks: ReadingBlock[] }) {
  return blocks.map((block) => <Block key={block.start} block={block} />)
}

function Block({ block }: { block: ReadingBlock }) {
  switch (block.kind) {
    case 'paragraph':
      return (
        <p className='wrap-anywhere'>
          <Inlines items={block.children} />
        </p>
      )
    case 'math':
      return (
        <div
          id={block.anchor}
          className='relative overflow-x-auto'
          data-reading-start={block.start}
          data-reading-end={block.end}
        >
          <ReadingMath tex={block.tex} display />
          {block.number && (
            <span className='absolute top-1/2 right-1 -translate-y-1/2'>({block.number})</span>
          )}
        </div>
      )
    case 'group': {
      if (block.name === 'quote' || block.name === 'quotation') {
        return (
          <blockquote className='space-y-3 border-l-2 pl-4'>
            <Blocks blocks={block.blocks} />
          </blockquote>
        )
      }
      const alignment =
        block.name === 'center'
          ? 'text-center'
          : block.name === 'flushright'
            ? 'text-right'
            : 'text-left'
      return (
        <div className={alignment}>
          <Blocks blocks={block.blocks} />
        </div>
      )
    }
    case 'list': {
      if (block.name === 'description') {
        return (
          <dl className='space-y-1 pl-6'>
            {block.items.map(({ term, blocks }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: The projection is replaced in source order.
              <Fragment key={index}>
                <dt className='font-semibold'>
                  <Inlines items={term} />
                </dt>
                <dd>
                  <Blocks blocks={blocks} />
                </dd>
              </Fragment>
            ))}
          </dl>
        )
      }
      const ordered = block.name === 'enumerate'
      const List = ordered ? 'ol' : 'ul'
      return (
        <List className={ordered ? 'list-decimal space-y-1 pl-6' : 'list-disc space-y-1 pl-6'}>
          {block.items.map(({ term, blocks }, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: The projection is replaced in source order.
            <li key={index}>
              <Inlines items={term} />
              <Blocks blocks={blocks} />
            </li>
          ))}
        </List>
      )
    }
    case 'table': {
      const row = (cells: ReadingInline[][], index: number, header = false) => (
        <tr key={index} className='border-b'>
          {cells.map((items, column) => {
            const Cell = header ? 'th' : 'td'
            const spec = block.columns[column]
            const alignment =
              spec === 'r' ? 'text-right' : spec === 'c' ? 'text-center' : 'text-left'
            return (
              <Cell
                // biome-ignore lint/suspicious/noArrayIndexKey: Table columns are positional source data.
                key={column}
                scope={header ? 'col' : undefined}
                className={`px-3 py-1 ${alignment}`}
              >
                <Inlines items={items} />
              </Cell>
            )
          })}
        </tr>
      )
      return (
        <div className='overflow-x-auto'>
          <table className='mx-auto border-y'>
            {block.header && <thead>{row(block.rows[0], 0, true)}</thead>}
            <tbody>
              {block.rows.slice(block.header ? 1 : 0).map((cells, index) => row(cells, index))}
            </tbody>
          </table>
        </div>
      )
    }
    case 'figure':
      return <ReadingFigure block={block} />
  }
}

function ReadingFigure({ block }: { block: Extract<ReadingBlock, { kind: 'figure' }> }) {
  const projectSessionId = useContext(ProjectSession)
  const logicalUrl = block.asset?.logicalUrl
  const [image, setImage] = useState<{ logicalUrl: string; url: string }>()
  useEffect(() => {
    if (!logicalUrl) return
    let active = true
    void resolveProjectAssetUrl(logicalUrl, projectSessionId, window.desktop.editor.resolveAsset)
      .then((url) => {
        if (active) setImage({ logicalUrl, url })
      })
      .catch((err: unknown) => {
        reportRendererOperationError(err, 'editor-v2.reading-figure')
        if (active) setImage({ logicalUrl, url: '' })
      })
    return () => {
      active = false
    }
  }, [logicalUrl, projectSessionId])
  const url = image?.logicalUrl === logicalUrl ? image?.url : undefined
  return (
    <figure id={block.anchor} className='my-5 text-center'>
      {url ? (
        <img
          src={url}
          alt={block.alt}
          loading='lazy'
          width={block.asset?.width}
          height={block.asset?.height}
          style={{ width: `${block.width * 100}%` }}
          className='mx-auto h-auto max-w-full'
          onError={() => logicalUrl && setImage({ logicalUrl, url: '' })}
        />
      ) : (
        (!logicalUrl || url === '') && (
          <p className='text-sm text-muted-foreground'>{block.alt || 'Image unavailable'}</p>
        )
      )}
      <figcaption className='mt-2 text-sm'>
        Figure {block.number}
        {block.caption && `. ${block.caption}`}
      </figcaption>
    </figure>
  )
}
