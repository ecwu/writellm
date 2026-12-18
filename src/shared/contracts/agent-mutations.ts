import { z } from 'zod'
import { agentModelRequestIdSchema, agentRunIdSchema, agentSessionIdSchema } from './agent'
import {
  blockNoteBlockSchema,
  blockNoteInlineContentSchema,
  blockMathSourceSchema,
  diagramSourceSchema,
  manuscriptAssetIdSchema,
  manuscriptBriefFieldsSchema,
  manuscriptIdSchema,
  sectionIdSchema,
  sectionRevisionIdSchema,
  sectionStatusSchema
} from './manuscript'
import { TABLE_MAX_CELL_TEXT, TABLE_MAX_COLUMNS, TABLE_MAX_ROWS } from '../manuscript-table'
import { projectSessionIdSchema } from './projects'
import { writingTaskIdSchema, writingTaskStepIdSchema } from './writing-task'
import { modelSubmitWritingRulesChangeArgsSchema, writingRuleSchema } from './writing-rules'

export const AGENT_MUTATION_SCHEMA_VERSION = 1
export const AGENT_TOOL_CONTRACT_VERSION = 16
export const AGENT_MUTATION_OPERATION_LIMIT = 50
export const AGENT_MUTATION_BLOCK_LIMIT = 100
export const AGENT_MUTATION_CITATION_LIMIT = 20
export const AGENT_MUTATION_PREVIEW_TEXT_LIMIT = 32_768

const strictObject = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict()
const uniqueStrings = <T extends z.ZodType<string>>(schema: T, maximum: number) =>
  z
    .array(schema)
    .max(maximum)
    .refine((values) => new Set(values).size === values.length, 'Values must be unique')

export const mutationCitationIdSchema = z.string().regex(/^citation-[a-f0-9]{40}$/)
export const mutationCitationIdsSchema = uniqueStrings(
  mutationCitationIdSchema,
  AGENT_MUTATION_CITATION_LIMIT
).default([])

const briefChangesSchema = manuscriptBriefFieldsSchema
  .partial()
  .strict()
  .refine((changes) => Object.keys(changes).length > 0, 'At least one brief field must change')

const modelBriefChangesSchema = manuscriptBriefFieldsSchema
  .omit({ extensible: true })
  .partial()
  .strict()
  .refine(
    (changes) => Object.keys(changes).length > 0,
    'Expected at least one Brief change field, received an empty changes object. Add one changed field and retry submit_brief_change once.'
  )

export const briefUpdateSchema = strictObject({
  schemaVersion: z.literal(AGENT_MUTATION_SCHEMA_VERSION).default(AGENT_MUTATION_SCHEMA_VERSION),
  manuscriptId: manuscriptIdSchema,
  baseBriefVersion: z.number().int().positive(),
  changes: briefChangesSchema,
  citationIds: mutationCitationIdsSchema
})

const createOutlineSectionSchema = strictObject({
  type: z.literal('createSection'),
  sectionId: z.uuid(),
  parentSectionId: sectionIdSchema.nullable(),
  position: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(500),
  objective: z.string().max(32_000).nullable(),
  status: sectionStatusSchema
})

const updateOutlineSectionSchema = strictObject({
  type: z.literal('updateSection'),
  sectionId: sectionIdSchema,
  title: z.string().trim().min(1).max(500).optional(),
  objective: z.string().max(32_000).nullable().optional(),
  status: sectionStatusSchema.optional()
}).refine(
  ({ title, objective, status }) =>
    title !== undefined || objective !== undefined || status !== undefined,
  'At least one section field must change'
)

const moveOutlineSectionSchema = strictObject({
  type: z.literal('moveSection'),
  sectionId: sectionIdSchema,
  parentSectionId: sectionIdSchema.nullable(),
  position: z.number().int().nonnegative()
})

const deleteOutlineSectionSchema = strictObject({
  type: z.literal('deleteSection'),
  sectionId: sectionIdSchema
})

export const outlineMutationOperationSchema = z.discriminatedUnion('type', [
  createOutlineSectionSchema,
  updateOutlineSectionSchema,
  moveOutlineSectionSchema,
  deleteOutlineSectionSchema
])

export const outlinePatchSchema = strictObject({
  schemaVersion: z.literal(AGENT_MUTATION_SCHEMA_VERSION).default(AGENT_MUTATION_SCHEMA_VERSION),
  manuscriptId: manuscriptIdSchema,
  baseOutlineVersion: z.number().int().positive(),
  operations: z.array(outlineMutationOperationSchema).min(1).max(AGENT_MUTATION_OPERATION_LIMIT),
  citationIds: mutationCitationIdsSchema
})

const blockUpdateSchema = strictObject({
  type: z
    .enum([
      'paragraph',
      'heading',
      'bulletListItem',
      'numberedListItem',
      'checkListItem',
      'quote',
      'codeBlock',
      'table'
    ])
    .optional(),
  props: z.record(z.string().min(1).max(100), z.unknown()).optional(),
  content: z.unknown().optional(),
  children: z.array(blockNoteBlockSchema).max(AGENT_MUTATION_BLOCK_LIMIT).optional()
}).refine((update) => Object.keys(update).length > 0, 'At least one block field must change')

const insertBlocksSchema = strictObject({
  type: z.literal('insertBlocks'),
  anchorBlockId: z.string().min(1).max(256).nullable(),
  placement: z.enum(['before', 'after', 'start', 'end']),
  blocks: z.array(blockNoteBlockSchema).min(1).max(AGENT_MUTATION_BLOCK_LIMIT)
}).refine(
  ({ anchorBlockId, placement }) =>
    anchorBlockId === null
      ? placement === 'start' || placement === 'end'
      : placement === 'before' || placement === 'after',
  'Placement does not match the anchor'
)

const updateBlockSchema = strictObject({
  type: z.literal('updateBlock'),
  blockId: z.string().min(1).max(256),
  update: blockUpdateSchema
})

const removeBlocksSchema = strictObject({
  type: z.literal('removeBlocks'),
  blockIds: uniqueStrings(z.string().min(1).max(256), AGENT_MUTATION_BLOCK_LIMIT).min(1)
})

const replaceBlocksSchema = strictObject({
  type: z.literal('replaceBlocks'),
  blockIds: uniqueStrings(z.string().min(1).max(256), AGENT_MUTATION_BLOCK_LIMIT).min(1),
  blocks: z.array(blockNoteBlockSchema).max(AGENT_MUTATION_BLOCK_LIMIT)
})

const moveBlocksSchema = strictObject({
  type: z.literal('moveBlocks'),
  blockIds: uniqueStrings(z.string().min(1).max(256), AGENT_MUTATION_BLOCK_LIMIT).min(1),
  anchorBlockId: z.string().min(1).max(256),
  placement: z.enum(['before', 'after'])
})

export const blockMutationOperationSchema = z.discriminatedUnion('type', [
  insertBlocksSchema,
  updateBlockSchema,
  removeBlocksSchema,
  replaceBlocksSchema,
  moveBlocksSchema
])

export const sectionPatchSchema = strictObject({
  schemaVersion: z.literal(AGENT_MUTATION_SCHEMA_VERSION).default(AGENT_MUTATION_SCHEMA_VERSION),
  sectionId: sectionIdSchema,
  baseRevisionId: sectionRevisionIdSchema,
  operations: z.array(blockMutationOperationSchema).min(1).max(AGENT_MUTATION_OPERATION_LIMIT),
  citationIds: mutationCitationIdsSchema
})

export const mutationProposalKindSchema = z.enum([
  'brief_update',
  'outline_patch',
  'section_patch',
  'generated_image_insert'
])

export const agentProposalToolNameSchema = z.enum([
  'submit_brief_change',
  'submit_writing_rules_change',
  'submit_outline_change',
  'submit_section_change',
  'generate_image'
])

const sectionRefSchema = z.discriminatedUnion('kind', [
  strictObject({
    kind: z.literal('existing'),
    sectionId: sectionIdSchema
  }),
  strictObject({
    kind: z.literal('created'),
    clientRef: z.string().min(1).max(256)
  })
])
const outlinePlacementSchema = z.discriminatedUnion('kind', [
  strictObject({ kind: z.literal('first') }),
  strictObject({ kind: z.literal('last') }),
  strictObject({ kind: z.literal('before'), anchor: sectionRefSchema }),
  strictObject({ kind: z.literal('after'), anchor: sectionRefSchema })
])

export const modelSubmitBriefChangeArgsSchema = strictObject({
  changes: modelBriefChangesSchema,
  citationIds: mutationCitationIdsSchema
})

export const modelSubmitWritingRulesChangeWithReviewArgsSchema =
  modelSubmitWritingRulesChangeArgsSchema.extend({
    citationIds: mutationCitationIdsSchema
  })

const modelOutlineOperationSchema = z.discriminatedUnion('type', [
  strictObject({
    type: z.literal('createSection'),
    clientRef: z.string().min(1).max(256),
    parent: sectionRefSchema.nullable(),
    placement: outlinePlacementSchema,
    title: z.string().trim().min(1).max(500),
    objective: z.string().max(32_000).nullable(),
    status: sectionStatusSchema
  }),
  strictObject({
    type: z.literal('updateSection'),
    section: sectionRefSchema,
    title: z.string().trim().min(1).max(500).optional(),
    objective: z.string().max(32_000).nullable().optional(),
    status: sectionStatusSchema.optional()
  }).refine(
    ({ title, objective, status }) =>
      title !== undefined || objective !== undefined || status !== undefined,
    'At least one section field must change'
  ),
  strictObject({
    type: z.literal('moveSection'),
    section: sectionRefSchema,
    parent: sectionRefSchema.nullable(),
    placement: outlinePlacementSchema
  }),
  strictObject({ type: z.literal('deleteSection'), section: sectionRefSchema })
])

export const modelSubmitOutlineChangeArgsSchema = strictObject({
  operations: z
    .array(modelOutlineOperationSchema)
    .min(1)
    .max(AGENT_MUTATION_OPERATION_LIMIT)
    .describe(
      'Copy existing sectionId values from read_outline; created references copy a preceding createSection.clientRef.'
    ),
  citationIds: mutationCitationIdsSchema
})

const blockPreconditionSchema = strictObject({
  blockId: z.string().min(1).max(256).describe('Copy read_section.blocks[].blockId from this run.'),
  expectedBlockHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .describe('Copy read_section.blocks[].blockHash for the same block from this run.')
})
const generateImageIterationSchema = strictObject({
  sourceBlock: blockPreconditionSchema,
  disposition: z
    .enum(['replace', 'insert_after'])
    .describe('Choose whether the candidate replaces the source or is inserted after it.')
})
const generateImageCommonShape = {
  sectionId: sectionIdSchema,
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(16_384)
    .refine(
      (value) => new TextEncoder().encode(value).byteLength <= 16_384,
      'Image prompt exceeds 16 KiB'
    ),
  altText: z.string().trim().min(1).max(2_000),
  caption: z.string().max(2_000),
  aspectRatio: z.enum(['auto', '1:1', '16:9']),
  imageSize: z.enum(['1K', '2K'])
}
export const generateImageArgsSchema = z.discriminatedUnion('mode', [
  strictObject({
    mode: z.literal('insert'),
    ...generateImageCommonShape,
    anchor: blockPreconditionSchema
      .nullable()
      .default(null)
      .describe('Copy a read_section block precondition, or omit for the section root.'),
    placement: z
      .enum(['before', 'after', 'start', 'end'])
      .describe('Use start/end at the root and before/after with an anchor.')
  }).refine(
    ({ anchor, placement }) =>
      anchor === null
        ? placement === 'start' || placement === 'end'
        : placement === 'before' || placement === 'after',
    'Image insertion expected start/end without an anchor or before/after with one'
  ),
  strictObject({
    mode: z.literal('iterate'),
    ...generateImageCommonShape,
    iteration: generateImageIterationSchema
  })
])

export const generateV2ImageArgsSchema = strictObject({
  mode: z.literal('insert'),
  ...generateImageCommonShape,
  baseRevisionId: z.uuid().describe('Copy the exact revisionId from read_section.'),
  anchor: strictObject({ blockId: z.uuid(), expectedBlockHash: z.hash('sha256') })
    .nullable()
    .default(null)
    .describe('Use a fully read LaTeX fragment ID and hash, or null for an empty section.'),
  placement: z.enum(['before', 'after', 'start'])
}).refine(
  ({ anchor, placement }) => (anchor === null) === (placement === 'start'),
  'Use start for an empty section or before or after a fragment anchor'
)

export const normalizedGenerateImageArgsSchema = strictObject({
  sectionId: sectionIdSchema,
  baseRevisionId: sectionRevisionIdSchema.optional(),
  anchor: blockPreconditionSchema.nullable(),
  placement: z.enum(['before', 'after', 'start', 'end']),
  prompt: generateImageCommonShape.prompt,
  altText: generateImageCommonShape.altText,
  caption: generateImageCommonShape.caption,
  aspectRatio: generateImageCommonShape.aspectRatio,
  imageSize: generateImageCommonShape.imageSize,
  iteration: generateImageIterationSchema.optional()
})
const textBlockTypeSchema = z.enum([
  'paragraph',
  'heading',
  'bulletListItem',
  'numberedListItem',
  'checkListItem',
  'quote',
  'codeBlock'
])
const tableAlignmentSchema = z.enum(['left', 'center', 'right', 'justify'])
export const modelTableCellInputSchema = z.union([
  z.string().max(TABLE_MAX_CELL_TEXT),
  strictObject({
    content: z.array(blockNoteInlineContentSchema).max(10_000),
    textAlignment: tableAlignmentSchema.optional()
  })
])
export const modelTableEditOperationSchema = z.discriminatedUnion('type', [
  strictObject({
    type: z.literal('setCell'),
    row: z
      .number()
      .int()
      .min(0)
      .max(TABLE_MAX_ROWS - 1),
    column: z
      .number()
      .int()
      .min(0)
      .max(TABLE_MAX_COLUMNS - 1),
    cell: modelTableCellInputSchema
  }),
  strictObject({
    type: z.literal('insertRows'),
    index: z.number().int().min(0).max(TABLE_MAX_ROWS),
    rows: z
      .array(z.array(modelTableCellInputSchema).min(1).max(TABLE_MAX_COLUMNS))
      .min(1)
      .max(TABLE_MAX_ROWS)
  }),
  strictObject({
    type: z.literal('deleteRows'),
    index: z
      .number()
      .int()
      .min(0)
      .max(TABLE_MAX_ROWS - 1),
    count: z.number().int().min(1).max(TABLE_MAX_ROWS)
  }),
  strictObject({
    type: z.literal('insertColumns'),
    index: z.number().int().min(0).max(TABLE_MAX_COLUMNS),
    columns: z
      .array(z.array(modelTableCellInputSchema).min(1).max(TABLE_MAX_ROWS))
      .min(1)
      .max(TABLE_MAX_COLUMNS)
  }),
  strictObject({
    type: z.literal('deleteColumns'),
    index: z
      .number()
      .int()
      .min(0)
      .max(TABLE_MAX_COLUMNS - 1),
    count: z.number().int().min(1).max(TABLE_MAX_COLUMNS)
  }),
  strictObject({
    type: z.literal('moveRow'),
    from: z
      .number()
      .int()
      .min(0)
      .max(TABLE_MAX_ROWS - 1),
    to: z
      .number()
      .int()
      .min(0)
      .max(TABLE_MAX_ROWS - 1)
  }),
  strictObject({
    type: z.literal('moveColumn'),
    from: z
      .number()
      .int()
      .min(0)
      .max(TABLE_MAX_COLUMNS - 1),
    to: z
      .number()
      .int()
      .min(0)
      .max(TABLE_MAX_COLUMNS - 1)
  }),
  strictObject({
    type: z.literal('setHeaders'),
    headerRows: z.union([z.literal(0), z.literal(1)]),
    headerCols: z.union([z.literal(0), z.literal(1)])
  }),
  strictObject({
    type: z.literal('setColumnAlignment'),
    column: z
      .number()
      .int()
      .min(0)
      .max(TABLE_MAX_COLUMNS - 1),
    textAlignment: tableAlignmentSchema
  })
])
const modelSectionOperationSchema = z.discriminatedUnion('type', [
  strictObject({
    type: z.literal('replaceBlockText'),
    target: blockPreconditionSchema,
    text: z.string().max(100_000)
  }),
  strictObject({
    type: z.literal('insertTextBlocks'),
    anchor: blockPreconditionSchema
      .nullable()
      .default(null)
      .describe('Copy a read_section block precondition, or omit for the section root.'),
    placement: z
      .enum(['before', 'after', 'start', 'end'])
      .describe('Use start/end at the root and before/after with an anchor.'),
    blocks: z
      .array(
        strictObject({
          clientRef: z.string().min(1).max(256).optional(),
          blockType: textBlockTypeSchema.default('paragraph'),
          text: z.string().max(100_000)
        })
      )
      .min(1)
      .max(AGENT_MUTATION_BLOCK_LIMIT)
  }).refine(
    ({ anchor, placement }) =>
      anchor === null
        ? placement === 'start' || placement === 'end'
        : placement === 'before' || placement === 'after',
    'Section insertion expected start/end without an anchor or before/after with one'
  ),
  strictObject({
    type: z.literal('insertRichBlock'),
    anchor: blockPreconditionSchema
      .nullable()
      .default(null)
      .describe('Copy a read_section block precondition, or omit for the section root.'),
    placement: z
      .enum(['before', 'after', 'start', 'end'])
      .describe('Use start/end at the root and before/after with an anchor.'),
    block: z.discriminatedUnion('blockType', [
      strictObject({
        clientRef: z.string().min(1).max(256).optional(),
        blockType: z.literal('mathBlock'),
        source: blockMathSourceSchema
      }),
      strictObject({
        clientRef: z.string().min(1).max(256).optional(),
        blockType: z.literal('diagram'),
        source: diagramSourceSchema,
        caption: z.string().max(2_000).default(''),
        altText: z.string().max(2_000).default('')
      })
    ])
  }).refine(
    ({ anchor, placement }) =>
      anchor === null
        ? placement === 'start' || placement === 'end'
        : placement === 'before' || placement === 'after',
    'Section insertion expected start/end without an anchor or before/after with one'
  ),
  strictObject({
    type: z.literal('removeBlocks'),
    targets: z.array(blockPreconditionSchema).min(1).max(AGENT_MUTATION_BLOCK_LIMIT)
  }),
  strictObject({
    type: z.literal('moveBlocks'),
    targets: z.array(blockPreconditionSchema).min(1).max(AGENT_MUTATION_BLOCK_LIMIT),
    anchor: blockPreconditionSchema,
    placement: z.enum(['before', 'after'])
  }),
  strictObject({
    type: z.literal('insertExistingImage'),
    source: strictObject({
      sectionId: sectionIdSchema,
      ...blockPreconditionSchema.shape
    }),
    anchor: blockPreconditionSchema.nullable().default(null),
    placement: z.enum(['before', 'after', 'start', 'end'])
  }).refine(
    ({ anchor, placement }) =>
      anchor === null
        ? placement === 'start' || placement === 'end'
        : placement === 'before' || placement === 'after',
    'Existing image insertion expected start/end without an anchor or before/after with one'
  ),
  strictObject({
    type: z.literal('insertTable'),
    anchor: blockPreconditionSchema.nullable().default(null),
    placement: z.enum(['before', 'after', 'start', 'end']),
    table: strictObject({
      clientRef: z.string().min(1).max(256).optional(),
      headerRows: z.union([z.literal(0), z.literal(1)]),
      headerCols: z.union([z.literal(0), z.literal(1)]),
      rows: z
        .array(z.array(modelTableCellInputSchema).min(1).max(TABLE_MAX_COLUMNS))
        .min(1)
        .max(TABLE_MAX_ROWS)
    })
  }).refine(
    ({ anchor, placement }) =>
      anchor === null
        ? placement === 'start' || placement === 'end'
        : placement === 'before' || placement === 'after',
    'Table insertion expected start/end without an anchor or before/after with one'
  ),
  strictObject({
    type: z.literal('editTable'),
    target: blockPreconditionSchema,
    operations: z.array(modelTableEditOperationSchema).min(1).max(AGENT_MUTATION_OPERATION_LIMIT)
  }),
  strictObject({
    type: z.literal('replaceCanonicalBlock'),
    target: blockPreconditionSchema,
    block: blockNoteBlockSchema.describe(
      'Copy the canonical block and preserve its ID. Inline formulas are atomic content objects shaped exactly as {"type":"math","content":"single-line LaTeX"}; preserve them during prose rewrites.'
    )
  })
])

export const modelSubmitSectionChangeArgsSchema = strictObject({
  sectionId: sectionIdSchema,
  operations: z.array(modelSectionOperationSchema).min(1).max(AGENT_MUTATION_OPERATION_LIMIT),
  citationIds: mutationCitationIdsSchema
})

const v2FragmentTargetSchema = strictObject({
  fragmentId: z.uuid(),
  expectedHash: z.hash('sha256')
})
const v2SourceSchema = z.string().min(1).max(65_536)
const v2InsertFragmentSchema = strictObject({
  type: z.literal('insertFragment'),
  anchor: v2FragmentTargetSchema.nullable(),
  placement: z.enum(['before', 'after', 'start']),
  source: v2SourceSchema
})
const v2ReplaceFragmentSchema = strictObject({
  type: z.literal('replaceFragment'),
  target: v2FragmentTargetSchema,
  source: v2SourceSchema
})
const v2DeleteFragmentSchema = strictObject({
  type: z.literal('deleteFragment'),
  target: v2FragmentTargetSchema
})

export const modelSubmitV2SectionChangeArgsSchema = strictObject({
  format: z.literal('v2'),
  sectionId: sectionIdSchema,
  baseRevisionId: z.uuid(),
  operations: z
    .array(
      z.discriminatedUnion('type', [
        v2InsertFragmentSchema,
        v2ReplaceFragmentSchema,
        v2DeleteFragmentSchema
      ])
    )
    .min(1)
    .max(AGENT_MUTATION_OPERATION_LIMIT),
  citationIds: mutationCitationIdsSchema
})

export const v2SectionMutationSchema = strictObject({
  schemaVersion: z.literal(1),
  sectionId: sectionIdSchema,
  baseRevisionId: sectionRevisionIdSchema,
  operations: z.array(z.never()).length(0),
  citationIds: mutationCitationIdsSchema,
  v2: strictObject({
    operations: z
      .array(
        z.discriminatedUnion('type', [
          v2InsertFragmentSchema.extend({ fragmentId: z.uuid() }),
          v2ReplaceFragmentSchema,
          v2DeleteFragmentSchema
        ])
      )
      .min(1)
      .max(AGENT_MUTATION_OPERATION_LIMIT)
  })
})
export type V2SectionMutation = z.infer<typeof v2SectionMutationSchema>

export const mutationCitedSourceSchema = strictObject({
  evidenceSchemaVersion: z.literal(2).optional(),
  citationId: mutationCitationIdSchema,
  knowledgeItemId: z.uuid(),
  referenceId: z.uuid().optional(),
  citationKey: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}$/u)
    .optional(),
  parseRevisionId: z.uuid(),
  chunkId: z.string().regex(/^chunk-[a-f0-9]{40}$/),
  sourceBlockIds: z.array(z.string().min(1).max(100)).max(1_000),
  excerpt: z.string().max(8_192).optional(),
  contentHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
  retrievedAt: z.iso.datetime().optional()
})

export const proposalPresentationTextSchema = strictObject({
  text: z.string().max(4_096).nullable(),
  truncated: z.boolean()
})

export const briefPresentationFieldSchema = z.enum([
  'title',
  'description',
  'topic',
  'targetAudience',
  'language',
  'styleTone',
  'scopeExclusions',
  'targetLength',
  'citationRequirements',
  'additionalInstructions'
])

const briefPresentationSchema = strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('brief_fields'),
  fields: z
    .array(
      strictObject({
        field: briefPresentationFieldSchema,
        before: proposalPresentationTextSchema,
        after: proposalPresentationTextSchema
      })
    )
    .min(1)
    .max(10)
})

const outlinePresentationLocationSchema = strictObject({
  parentSectionId: sectionIdSchema.nullable(),
  parentTitle: z.string().max(500).nullable(),
  position: z.number().int().nonnegative()
})

const outlinePresentationSectionSchema = strictObject({
  sectionId: sectionIdSchema,
  title: z.string().max(500),
  location: outlinePresentationLocationSchema,
  objective: proposalPresentationTextSchema,
  status: sectionStatusSchema
})

const outlinePresentationFieldChangeSchema = z.discriminatedUnion('field', [
  strictObject({
    field: z.literal('title'),
    before: proposalPresentationTextSchema,
    after: proposalPresentationTextSchema
  }),
  strictObject({
    field: z.literal('objective'),
    before: proposalPresentationTextSchema,
    after: proposalPresentationTextSchema
  }),
  strictObject({
    field: z.literal('status'),
    before: proposalPresentationTextSchema,
    after: proposalPresentationTextSchema
  })
])

const outlinePresentationOperationSchema = z.discriminatedUnion('type', [
  strictObject({ type: z.literal('create'), section: outlinePresentationSectionSchema }),
  strictObject({
    type: z.literal('update'),
    sectionId: sectionIdSchema,
    title: z.string().max(500),
    changes: z.array(outlinePresentationFieldChangeSchema).min(1).max(3)
  }),
  strictObject({
    type: z.literal('move'),
    sectionId: sectionIdSchema,
    title: z.string().max(500),
    before: outlinePresentationLocationSchema,
    after: outlinePresentationLocationSchema
  }),
  strictObject({ type: z.literal('delete'), section: outlinePresentationSectionSchema })
])

const outlinePresentationSchema = strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('outline_operations'),
  operations: z.array(outlinePresentationOperationSchema).min(1).max(AGENT_MUTATION_OPERATION_LIMIT)
})

const writingRulePresentationChangeSchema = strictObject({
  action: z.enum(['add', 'update', 'enable', 'disable', 'remove']),
  ruleId: z.uuid(),
  before: writingRuleSchema.nullable(),
  after: writingRuleSchema.nullable()
})

const writingRulesPresentationSchema = strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('writing_rules'),
  changes: z.array(writingRulePresentationChangeSchema).min(1).max(AGENT_MUTATION_OPERATION_LIMIT)
})

const tableDiffPresentationSchema = strictObject({
  schemaVersion: z.literal(1),
  kind: z.literal('table_diff'),
  tables: z
    .array(
      strictObject({
        blockId: z.string().min(1).max(256),
        beforeRows: z.number().int().nonnegative().max(TABLE_MAX_ROWS),
        beforeColumns: z.number().int().nonnegative().max(TABLE_MAX_COLUMNS),
        afterRows: z.number().int().nonnegative().max(TABLE_MAX_ROWS),
        afterColumns: z.number().int().nonnegative().max(TABLE_MAX_COLUMNS),
        structuralChanges: z.array(z.string().max(256)).max(50),
        changedCells: z
          .array(
            strictObject({
              row: z
                .number()
                .int()
                .nonnegative()
                .max(TABLE_MAX_ROWS - 1),
              column: z
                .number()
                .int()
                .nonnegative()
                .max(TABLE_MAX_COLUMNS - 1),
              before: proposalPresentationTextSchema,
              after: proposalPresentationTextSchema
            })
          )
          .max(100),
        truncated: z.boolean()
      })
    )
    .min(1)
    .max(50)
})

export const proposalPresentationSchema = z.discriminatedUnion('kind', [
  briefPresentationSchema,
  outlinePresentationSchema,
  writingRulesPresentationSchema,
  tableDiffPresentationSchema
])

export const mutationPreviewSchema = strictObject({
  summary: z.string().min(1).max(2_000),
  affectedSectionIds: uniqueStrings(sectionIdSchema, AGENT_MUTATION_OPERATION_LIMIT),
  beforeText: z.string().max(AGENT_MUTATION_PREVIEW_TEXT_LIMIT),
  afterText: z.string().max(AGENT_MUTATION_PREVIEW_TEXT_LIMIT),
  beforeTextTruncated: z.boolean(),
  afterTextTruncated: z.boolean(),
  citedSources: z.array(mutationCitedSourceSchema).max(AGENT_MUTATION_CITATION_LIMIT),
  presentation: proposalPresentationSchema.optional()
})

export const mutationProposalToolResultSchema = strictObject({
  proposalId: z.uuid(),
  kind: mutationProposalKindSchema,
  status: z.literal('pending'),
  preview: mutationPreviewSchema,
  createdSectionRefs: z.record(z.string().min(1).max(256), z.uuid()).optional(),
  createdBlockRefs: z.record(z.string().min(1).max(256), z.string().min(1).max(256)).optional()
})

export const mutationProposalOutcomeSchema = strictObject({
  outcome: z.enum(['pending_review', 'applied', 'rejected', 'conflict', 'already_satisfied']),
  proposalId: z.uuid(),
  effectiveProposalId: z.uuid(),
  kind: mutationProposalKindSchema,
  message: z.string().min(1).max(4_096).nullable()
})

export const submitChangeResultSchema = strictObject({
  proposal: strictObject({
    proposalId: z.uuid(),
    kind: mutationProposalKindSchema,
    status: z.enum([
      'pending',
      'generating',
      'approved',
      'rejected',
      'applied',
      'failed',
      'undone',
      'superseded',
      'conflicted',
      'satisfied'
    ])
  }),
  application: strictObject({
    status: z.enum(['not_applied', 'applied', 'conflict', 'no_change']),
    resultingBriefVersion: z.number().int().positive().optional(),
    resultingOutlineVersion: z.number().int().positive().optional(),
    resultingRevisionId: z.uuid().optional(),
    createdSectionRefs: z.record(z.string().min(1).max(256), z.uuid()).optional(),
    createdBlockRefs: z.record(z.string().min(1).max(256), z.string().min(1).max(256)).optional()
  }),
  continuation: z.enum(['continue', 'pause_for_review', 'finish']),
  warnings: z
    .array(strictObject({ code: z.string().min(1).max(100), message: z.string().max(1_000) }))
    .max(20)
})

const proposalProvenanceSchema = strictObject({
  modelRequestId: agentModelRequestIdSchema,
  citedSources: z.array(mutationCitedSourceSchema).max(AGENT_MUTATION_CITATION_LIMIT),
  createdSectionRefs: z.record(z.string().min(1).max(256), z.uuid()).optional(),
  createdBlockRefs: z.record(z.string().min(1).max(256), z.string().min(1).max(256)).optional()
})

const generatedImageMutationSchema = strictObject({
  schemaVersion: z.literal(1),
  sectionId: sectionIdSchema,
  baseRevisionId: sectionRevisionIdSchema,
  v2: z.literal(true).optional(),
  anchor: blockPreconditionSchema.nullable(),
  placement: z.enum(['before', 'after', 'start', 'end']),
  prompt: z.string().min(1).max(16_384),
  altText: z.string().min(1).max(2_000),
  caption: z.string().max(2_000),
  aspectRatio: z.enum(['auto', '1:1', '16:9']),
  imageSize: z.enum(['1K', '2K']),
  iteration: strictObject({
    sourceBlock: blockPreconditionSchema,
    disposition: z.enum(['replace', 'insert_after']),
    parentAssetId: manuscriptAssetIdSchema
  })
    .nullable()
    .default(null),
  assetId: z.uuid().nullable(),
  imageModelRequestId: z.uuid().nullable()
})

export const persistedMutationProposalPayloadSchema = z.discriminatedUnion('kind', [
  strictObject({
    schemaVersion: z.literal(AGENT_MUTATION_SCHEMA_VERSION),
    kind: z.literal('brief_update'),
    mutation: briefUpdateSchema,
    preview: mutationPreviewSchema,
    provenance: proposalProvenanceSchema
  }),
  strictObject({
    schemaVersion: z.literal(AGENT_MUTATION_SCHEMA_VERSION),
    kind: z.literal('outline_patch'),
    mutation: outlinePatchSchema,
    preview: mutationPreviewSchema,
    provenance: proposalProvenanceSchema
  }),
  strictObject({
    schemaVersion: z.literal(AGENT_MUTATION_SCHEMA_VERSION),
    kind: z.literal('section_patch'),
    mutation: z.union([sectionPatchSchema, v2SectionMutationSchema]),
    preview: mutationPreviewSchema,
    provenance: proposalProvenanceSchema
  }),
  strictObject({
    schemaVersion: z.literal(AGENT_MUTATION_SCHEMA_VERSION),
    kind: z.literal('generated_image_insert'),
    mutation: generatedImageMutationSchema,
    preview: mutationPreviewSchema,
    provenance: proposalProvenanceSchema
  })
])

export const mutationProposalStatusSchema = z.enum([
  'pending',
  'generating',
  'approved',
  'rejected',
  'applied',
  'failed',
  'undone',
  'superseded',
  'conflicted',
  'satisfied'
])

export const mutationProposalRecordSchema = strictObject({
  proposalId: z.uuid(),
  agentSessionId: agentSessionIdSchema,
  agentRunId: agentRunIdSchema,
  agentToolCallId: z.string().min(1).max(256),
  kind: mutationProposalKindSchema,
  payload: persistedMutationProposalPayloadSchema,
  status: mutationProposalStatusSchema,
  decisionAt: z.iso.datetime().nullable(),
  appliedRevisionId: sectionRevisionIdSchema.nullable(),
  appliedBriefVersion: z.number().int().positive().nullable(),
  appliedOutlineVersion: z.number().int().positive().nullable(),
  undoRevisionId: sectionRevisionIdSchema.nullable(),
  replacesProposalId: z.uuid().nullable(),
  rejectedReason: z.string().max(4_096).nullable(),
  writingTaskId: writingTaskIdSchema.nullable().default(null),
  writingTaskStepId: writingTaskStepIdSchema.nullable().default(null),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime()
})

const proposalActionBase = {
  projectSessionId: projectSessionIdSchema,
  agentSessionId: agentSessionIdSchema,
  proposalId: z.uuid()
}

export const approveMutationProposalInputSchema = strictObject(proposalActionBase)
export const rejectMutationProposalInputSchema = strictObject({
  ...proposalActionBase,
  reason: z.string().trim().min(1).max(4_096),
  continueRequested: z.boolean().default(false)
})
export const undoMutationProposalInputSchema = strictObject(proposalActionBase)
export const cancelImageGenerationInputSchema = strictObject(proposalActionBase)
export const cancelImageGenerationResultSchema = strictObject({ cancelled: z.boolean() })

export const mutationSectionChangedSchema = strictObject({
  projectSessionId: projectSessionIdSchema,
  proposalId: z.uuid(),
  sectionId: sectionIdSchema,
  sectionRevisionId: sectionRevisionIdSchema,
  reason: z.enum(['applied', 'undone'])
})

export const mutationProposalChangedSchema = strictObject({
  projectSessionId: projectSessionIdSchema,
  agentSessionId: agentSessionIdSchema,
  proposalId: z.uuid(),
  kind: mutationProposalKindSchema,
  status: mutationProposalStatusSchema,
  sectionChanged: mutationSectionChangedSchema.nullable()
})

export const mutationProposalActionResultSchema = strictObject({
  proposal: mutationProposalRecordSchema,
  sectionChanged: mutationSectionChangedSchema.nullable(),
  warnings: z.array(z.string().min(1).max(1_000)).max(20).default([])
})

const mutationProposalConflictSchema = strictObject({
  code: z.enum([
    'target_missing',
    'target_changed',
    'structure_changed',
    'id_collision',
    'base_unavailable',
    'invalid_result'
  ]),
  message: z.string().min(1).max(4_096)
})

export const approveMutationProposalResultSchema = z.discriminatedUnion('outcome', [
  strictObject({
    outcome: z.literal('applied'),
    proposal: mutationProposalRecordSchema,
    sectionChanged: mutationSectionChangedSchema.nullable(),
    warnings: z.array(z.string().min(1).max(1_000)).max(20).default([])
  }),
  strictObject({
    outcome: z.literal('refresh_required'),
    previousProposal: mutationProposalRecordSchema,
    proposal: mutationProposalRecordSchema,
    sectionChanged: z.null(),
    warnings: z.array(z.string().min(1).max(1_000)).max(20).default([])
  }),
  strictObject({
    outcome: z.literal('conflict'),
    proposal: mutationProposalRecordSchema,
    conflict: mutationProposalConflictSchema,
    sectionChanged: z.null(),
    warnings: z.array(z.string().min(1).max(1_000)).max(20).default([])
  }),
  strictObject({
    outcome: z.literal('already_satisfied'),
    proposal: mutationProposalRecordSchema,
    sectionChanged: z.null(),
    warnings: z.array(z.string().min(1).max(1_000)).max(20).default([])
  })
])

export const mutationSubscriptionInputSchema = strictObject({
  projectSessionId: projectSessionIdSchema,
  subscriptionId: z.uuid()
})

export type BriefUpdate = z.infer<typeof briefUpdateSchema>
export type OutlinePatch = z.infer<typeof outlinePatchSchema>
export type OutlineMutationOperation = z.infer<typeof outlineMutationOperationSchema>
export type SectionPatch = z.infer<typeof sectionPatchSchema>
export type GenerateImageArgs = z.infer<typeof generateImageArgsSchema>
export type NormalizedGenerateImageArgs = z.infer<typeof normalizedGenerateImageArgsSchema>
export type BlockMutationOperation = z.infer<typeof blockMutationOperationSchema>
export type MutationProposalKind = z.infer<typeof mutationProposalKindSchema>
export type ProposalPresentation = z.infer<typeof proposalPresentationSchema>
export type ProposalPresentationText = z.infer<typeof proposalPresentationTextSchema>
export type AgentProposalToolName = z.infer<typeof agentProposalToolNameSchema>
export type MutationCitedSource = z.infer<typeof mutationCitedSourceSchema>
export type MutationPreview = z.infer<typeof mutationPreviewSchema>
export type MutationProposalToolResult = z.infer<typeof mutationProposalToolResultSchema>
export type MutationProposalOutcome = z.infer<typeof mutationProposalOutcomeSchema>
export type SubmitChangeResult = z.infer<typeof submitChangeResultSchema>
export type PersistedMutationProposalPayload = z.infer<
  typeof persistedMutationProposalPayloadSchema
>
export type MutationProposalRecord = z.infer<typeof mutationProposalRecordSchema>
export type MutationSectionChanged = z.infer<typeof mutationSectionChangedSchema>
export type MutationProposalChanged = z.infer<typeof mutationProposalChangedSchema>
export type MutationProposalActionResult = z.infer<typeof mutationProposalActionResultSchema>
export type ApproveMutationProposalResult = z.infer<typeof approveMutationProposalResultSchema>
