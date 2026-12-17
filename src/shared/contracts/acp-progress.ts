import { z } from 'zod'

const identifier = z.string().min(1).max(1_024)
const text = z.string().max(4_096)
const timestamp = z.number().int().nonnegative()
const base = {
  schemaVersion: z.literal(1),
  timestamp
} as const

export const acpPlanEntrySchema = z
  .object({
    content: z.string().min(1).max(4_096),
    priority: z.enum(['high', 'medium', 'low']).optional(),
    status: z.enum(['pending', 'in_progress', 'completed'])
  })
  .strict()

export const acpAvailableCommandSchema = z
  .object({
    name: z.string().min(1).max(128),
    description: z.string().max(4_096),
    input: z
      .object({ hint: z.string().max(1_024) })
      .strict()
      .optional()
  })
  .strict()

export const acpProgressPayloadSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...base,
      kind: z.literal('thought'),
      messageId: identifier.optional(),
      text: z.string().min(1).max(262_144)
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('plan'),
      planId: identifier.optional(),
      operation: z.enum(['replace', 'update', 'remove']),
      entries: z.array(acpPlanEntrySchema).max(128)
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('tool'),
      toolCallId: identifier,
      title: text,
      toolKind: z.string().max(128).optional(),
      name: z.string().max(256).optional(),
      status: z.enum(['pending', 'in_progress', 'completed', 'failed', 'cancelled'])
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('usage'),
      used: z.number().int().nonnegative().max(1_000_000_000_000),
      size: z.number().int().nonnegative().max(1_000_000_000_000),
      cost: z
        .object({
          amount: z.number().nonnegative().max(1_000_000_000_000),
          currency: z.string().min(1).max(16)
        })
        .strict()
        .optional()
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('commands'),
      commands: z.array(acpAvailableCommandSchema).max(1_024)
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('compaction'),
      compactionId: identifier,
      status: z.string().min(1).max(64),
      summary: z.string().max(262_144).optional(),
      error: text.optional()
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('session_info'),
      title: z.string().max(500).nullable().optional(),
      updatedAt: z.string().max(64).nullable().optional()
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('notice'),
      severity: z.string().min(1).max(32),
      title: z.string().min(1).max(1_024),
      description: text.optional()
    })
    .strict()
])

export type AcpProgressPayload = z.infer<typeof acpProgressPayloadSchema>
export type AcpAvailableCommand = z.infer<typeof acpAvailableCommandSchema>
export type AcpPlanEntry = z.infer<typeof acpPlanEntrySchema>
