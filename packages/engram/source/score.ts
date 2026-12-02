import { z } from 'zod'

export const scoreSchema = z.object({
  name: z.string(),
  pass: z.boolean().optional(),
  value: z.number().optional(),
  label: z.string().optional(),
  probs: z.record(z.string(), z.number().min(0).max(1)).optional(),
  confidence: z.number().min(0).max(1).optional(),
  reasoning: z.string().optional(),
  skipped: z.boolean().optional(),
  error: z.string().optional(),
  target: z.object({ spanId: z.string().optional(), turn: z.int().nonnegative().optional() }).optional(),
  evidence: z
    .object({
      spanIds: z.array(z.string()).optional(),
      auditIds: z.array(z.string()).optional(),
      snapshots: z.array(z.string()).optional()
    })
    .optional(),
  source: z.object({
    kind: z.enum(['code', 'judge', 'classifier']),
    model: z.string().optional(),
    cached: z.boolean().optional(),
    costUsd: z.number().nonnegative().optional()
  }),
  get parts() {
    return z.array(scoreSchema).optional()
  }
})

export type Score = z.infer<typeof scoreSchema>

export const spentUsd = (score: Score): number =>
  score.parts === undefined
    ? score.source.cached === true
      ? 0
      : (score.source.costUsd ?? 0)
    : score.parts.reduce((total, part) => total + spentUsd(part), 0)
