import { z } from 'zod'
import { publicationOptionsSchema } from './publication'

export const manuscriptLayoutSchema = z.strictObject({
  pageSize: z.enum(['A4', 'letter']).default('A4'),
  margins: z.enum(['standard', 'compact', 'wide']).default('standard'),
  includeTableOfContents: z.boolean().default(false),
  includeReferences: z.boolean().default(true)
})
export type ManuscriptLayout = z.infer<typeof manuscriptLayoutSchema>
export const DEFAULT_MANUSCRIPT_LAYOUT = Object.freeze(manuscriptLayoutSchema.parse({}))
export function manuscriptLayoutMarginsMm(margins: ManuscriptLayout['margins']): number {
  return { standard: 25, compact: 18, wide: 32 }[margins]
}
export function layoutToPublicationOptions(
  { margins, ...layout }: ManuscriptLayout,
  base?: z.input<typeof publicationOptionsSchema>
): z.output<typeof publicationOptionsSchema> {
  const mm = manuscriptLayoutMarginsMm(margins)
  return publicationOptionsSchema.parse({
    ...base,
    ...layout,
    marginsMm: { top: mm, right: mm, bottom: mm, left: mm }
  })
}
