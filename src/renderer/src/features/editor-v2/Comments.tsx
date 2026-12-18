import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { V2Fragment, V2Result } from '../../../../shared/contracts/editor-v2'
import { COMMENT_QUOTE_MAX_LENGTH } from '../../../../shared/contracts/manuscript-comments'
import type { ActiveProject } from '../../../../shared/contracts/projects'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { reportRendererOperationError } from '../../diagnostics'

interface Props {
  project: ActiveProject
  sectionId: string
  revisionId: string
  fragments: V2Fragment[]
  selection?: V2Result['selection']
}

function getTarget({ sectionId, revisionId, fragments, selection }: Props) {
  if (
    selection?.sectionId !== sectionId ||
    selection.revisionId !== revisionId ||
    selection.start >= selection.end ||
    selection.end - selection.start > COMMENT_QUOTE_MAX_LENGTH
  )
    return null
  const fragment = fragments.find(({ fragmentId }) => fragmentId === selection.fragmentId)
  if (fragment === undefined || selection.end > fragment.source.length) return null
  return {
    revisionId,
    fragmentId: fragment.fragmentId,
    from: selection.start,
    to: selection.end,
    quote: fragment.source.slice(selection.start, selection.end)
  }
}

export function Comments(props: Props): React.JSX.Element {
  return <SectionComments key={`${props.project.projectSessionId}:${props.sectionId}`} {...props} />
}

function SectionComments(props: Props): React.JSX.Element {
  const {
    project: { projectSessionId },
    sectionId,
    revisionId
  } = props
  const [composer, setComposer] = useState<ReturnType<typeof getTarget>>(null)
  const [draft, setDraft] = useState('')
  const [replies, setReplies] = useState<Record<string, string>>({})
  const [threadId, setThreadId] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const baseKey = ['editor-v2-comments', projectSessionId, sectionId]
  const comments = window.desktop.manuscript
  const threads = useInfiniteQuery({
    queryKey: [...baseKey, 'list', revisionId],
    queryFn: ({ pageParam }) =>
      comments.listComments({
        projectSessionId,
        sectionId,
        status: 'all',
        ...(pageParam === undefined ? {} : { cursor: pageParam })
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: 3_000
  })
  const detail = useQuery({
    queryKey: [...baseKey, 'thread', revisionId, threadId],
    queryFn: () =>
      threadId === null ? null : comments.readComment({ projectSessionId, threadId }),
    enabled: threadId !== null,
    refetchInterval: 3_000
  })
  const mutation = useMutation({
    mutationFn: (operation: () => Promise<unknown>) => operation(),
    onError: (err) => reportRendererOperationError(err, 'editor-v2-comments'),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: baseKey })
    }
  })
  const target = getTarget(props)
  const thread = detail.data
  const busy = mutation.isPending
  const reply = threadId === null ? '' : (replies[threadId] ?? '')

  return (
    <section
      aria-labelledby='editor-v2-comments-heading'
      className='flex w-full min-w-0 max-h-64 flex-col gap-3 overflow-y-auto'
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 id='editor-v2-comments-heading' className='text-sm font-medium'>
          Comments
        </h2>
        <Button
          variant='outline'
          size='sm'
          disabled={target === null || composer !== null || busy}
          onClick={() => setComposer(target)}
        >
          Add comment
        </Button>
      </div>
      {composer !== null && (
        <form
          className='flex flex-col gap-2'
          onSubmit={(event) => {
            event.preventDefault()
            mutation.mutate(async () => {
              const created = await comments.createComment({
                projectSessionId,
                sectionId,
                ...composer,
                body: draft
              })
              setComposer(null)
              setDraft('')
              setThreadId(created.threadId)
            })
          }}
        >
          <blockquote className='line-clamp-3 whitespace-pre-wrap break-words border-l-2 pl-2 text-sm'>
            {composer.quote}
          </blockquote>
          <Textarea
            aria-label='Comment'
            rows={3}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          {composer.revisionId !== revisionId && (
            <p role='alert' className='text-sm text-destructive'>
              The selected text is from an earlier revision.
            </p>
          )}
          <div className='flex justify-end gap-2'>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              disabled={busy}
              onClick={() => setComposer(null)}
            >
              Cancel
            </Button>
            <Button
              size='sm'
              disabled={busy || draft.trim().length === 0 || composer.revisionId !== revisionId}
            >
              Comment
            </Button>
          </div>
        </form>
      )}
      {threads.isError && (
        <p role='alert' className='text-sm text-destructive'>
          Comments could not be loaded.
        </p>
      )}
      {threads.data?.pages[0]?.threads.length === 0 && (
        <p className='text-sm text-muted-foreground'>No comments in this section</p>
      )}
      <ul className='flex flex-col gap-1'>
        {threads.data?.pages
          .flatMap((page) => page.threads)
          .map((summary) => (
            <li key={summary.threadId}>
              <Button
                variant={summary.threadId === threadId ? 'secondary' : 'ghost'}
                size='sm'
                className='w-full justify-start'
                aria-expanded={summary.threadId === threadId}
                onClick={() => {
                  setThreadId((current) => (current === summary.threadId ? null : summary.threadId))
                  mutation.reset()
                }}
                disabled={busy}
              >
                <span className='truncate'>{summary.anchor.quote}</span>
                {summary.anchor.status === 'orphaned' && <span>Needs relinking</span>}
                {summary.status === 'resolved' && <span>Resolved</span>}
              </Button>
            </li>
          ))}
      </ul>
      {threads.hasNextPage && (
        <Button
          variant='outline'
          size='sm'
          disabled={threads.isFetchingNextPage}
          onClick={() => void threads.fetchNextPage()}
        >
          Load more
        </Button>
      )}
      {detail.isError && (
        <p role='alert' className='text-sm text-destructive'>
          The selected comment could not be opened.
        </p>
      )}
      {thread != null && (
        <div className='flex flex-col gap-2 border-t pt-2'>
          <ul className='flex flex-col gap-2'>
            {thread.messages.map((message) => (
              <li key={message.messageId} className='text-sm'>
                {message.author === 'agent' && <span className='font-medium'>Agent</span>}
                <p className='whitespace-pre-wrap break-words'>{message.body}</p>
              </li>
            ))}
          </ul>
          <div className='flex flex-wrap gap-2'>
            <Button
              variant='outline'
              size='sm'
              disabled={busy}
              onClick={() =>
                mutation.mutate(() => {
                  const input = {
                    projectSessionId,
                    threadId: thread.threadId,
                    expectedVersion: thread.version
                  }
                  return thread.status === 'open'
                    ? comments.resolveComment(input)
                    : comments.reopenComment(input)
                })
              }
            >
              {thread.status === 'open' ? 'Resolve' : 'Reopen'}
            </Button>
            {thread.anchor.status === 'orphaned' && (
              <Button
                variant='outline'
                size='sm'
                disabled={target === null || busy}
                onClick={() => {
                  if (target === null) return
                  mutation.mutate(() =>
                    comments.reanchorComment({
                      projectSessionId,
                      threadId: thread.threadId,
                      expectedVersion: thread.version,
                      ...target
                    })
                  )
                }}
              >
                Relink to selection
              </Button>
            )}
          </div>
          {thread.status === 'open' && (
            <form
              className='flex flex-col gap-2'
              onSubmit={(event) => {
                event.preventDefault()
                mutation.mutate(async () => {
                  await comments.replyComment({
                    projectSessionId,
                    threadId: thread.threadId,
                    expectedVersion: thread.version,
                    body: reply
                  })
                  setReplies((current) => ({ ...current, [thread.threadId]: '' }))
                })
              }}
            >
              <Textarea
                aria-label='Reply'
                rows={2}
                value={reply}
                disabled={busy}
                onChange={(event) => {
                  const value = event.target.value
                  setReplies((current) => ({ ...current, [thread.threadId]: value }))
                }}
              />
              <Button className='self-end' size='sm' disabled={busy || reply.trim().length === 0}>
                Reply
              </Button>
            </form>
          )}
        </div>
      )}
      {mutation.isError && (
        <p role='alert' className='text-sm text-destructive'>
          The comment changed or the operation could not be completed. Try again.
        </p>
      )}
    </section>
  )
}
