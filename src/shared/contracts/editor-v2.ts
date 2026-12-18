import { manuscriptAssetUrlSchema } from './manuscript'
import { manuscriptLayoutSchema } from './manuscript-layout'
import { z } from 'zod'
import { projectSessionIdSchema } from './projects'

export const fragmentSchema = z.strictObject({
  fragmentId: z.uuid(),
  source: z.string().max(2_000_000)
})
export type V2Fragment = z.infer<typeof fragmentSchema>
const id = z.uuid()
const generation = z.number().int().nonnegative()
const base = { sectionId: id, baseRevisionId: id, generation }
export const v2PassageSchema = z.strictObject({
  sectionId: id,
  revisionId: id,
  fragmentId: id,
  start: generation,
  end: generation,
  text: z.string().min(1).max(16000)
})
export type V2Passage = z.infer<typeof v2PassageSchema>
const request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('load'), sectionId: id.optional() }),
  z.strictObject({ action: z.literal('appendTex'), ...base }),
  z.strictObject({
    action: z.literal('save'),
    ...base,
    source: z.string().max(2_000_000),
    flushToken: id.optional()
  }),
  z.strictObject({ action: z.enum(['submit', 'discard', 'undo']), ...base }),
  z.strictObject({ action: z.enum(['render', 'cancel', 'readView', 'conversionPlan']) }),
  z.strictObject({
    action: z.literal('exportSource'),
    delivery: z.enum(['zip', 'folder']).default('zip'),
    citationMode: z.enum(['formatted', 'cite']).default('formatted'),
    includeBibtex: z.boolean().default(true),
    singleFile: z.boolean().default(false)
  }),
  z.strictObject({ action: z.literal('exportPdf'), digest: z.string().length(64) }),
  z.strictObject({
    action: z.literal('convert'),
    digest: z.string().length(64),
    acceptedLosses: z.array(z.string())
  }),
  z.strictObject({
    action: z.enum(['candidate', 'accept', 'reject', 'requestChanges']),
    proposalId: id,
    feedback: z.string().max(8000).optional()
  }),
  z.strictObject({
    action: z.literal('locate'),
    digest: z.string().length(64),
    page: generation,
    text: z.string().min(1).max(16000)
  })
])
export const editorV2InputSchema = z.strictObject({
  projectSessionId: projectSessionIdSchema,
  request
})
export type V2Request = z.input<typeof request>
const selection = v2PassageSchema.omit({ text: true })
export const v2ReadingViewSchema = z.strictObject({
  sections: z.array(
    z.strictObject({
      sectionId: id,
      revisionId: id,
      title: z.string(),
      level: generation,
      fragments: z.array(fragmentSchema)
    })
  ),
  citations: z.record(z.string(), z.string()),
  bibliography: z.array(z.strictObject({ citationKey: z.string(), formatted: z.string() })),
  assets: z.record(
    id,
    z.strictObject({
      logicalUrl: manuscriptAssetUrlSchema,
      caption: z.string().optional(),
      width: z.number().positive().optional(),
      height: z.number().positive().optional()
    })
  ),
  brief: z.strictObject({ title: z.string(), author: z.string() }),
  layout: manuscriptLayoutSchema,
  hasUncommittedDrafts: z.boolean()
})
export type V2ReadingView = z.infer<typeof v2ReadingViewSchema>
export const editorV2ResultSchema = z.strictObject({
  readView: v2ReadingViewSchema.optional(),
  status: z.enum([
    'ready',
    'empty',
    'unavailable',
    'failed',
    'conflict',
    'cancelled',
    'saved',
    'exported'
  ]),
  message: z.string().optional(),
  line: generation.optional(),
  sectionId: id.optional(),
  revisionId: id.optional(),
  fragments: z.array(fragmentSchema).optional(),
  draft: z
    .strictObject({ source: z.string(), generation, baseRevisionId: id })
    .nullable()
    .optional(),
  previewUrl: z.string().optional(),
  digest: z.string().optional(),
  pages: z.array(z.strictObject({ sectionId: id, page: generation })).optional(),
  selection: selection.optional(),
  candidates: z
    .array(selection.extend({ cue: z.string().min(1).max(200) }))
    .min(1)
    .max(50)
    .optional(),
  proposal: z
    .strictObject({
      proposalId: id,
      outline: z
        .strictObject({
          before: z.string(),
          after: z.string(),
          version: generation,
          sections: z.array(z.strictObject({ sectionId: id, level: generation, title: z.string() }))
        })
        .optional(),
      sectionId: id,
      baseRevisionId: id,
      fragments: z.array(fragmentSchema)
    })
    .optional(),
  losses: z.array(z.string()).optional(),
  summary: z.array(z.string()).optional()
})
export type V2Result = z.infer<typeof editorV2ResultSchema>
