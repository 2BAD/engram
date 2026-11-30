import { z } from 'zod'

export const toolSourceSchema = z.enum(['mcp', 'local', 'http'])

export const systemConfigSchema = z.object({
  runtime: z.object({ name: z.string(), version: z.string().optional() }),
  models: z.array(z.object({ role: z.string(), id: z.string(), params: z.record(z.string(), z.unknown()).optional() })),
  prompts: z.record(z.string(), z.string()),
  tools: z.array(
    z.object({ name: z.string(), source: toolSourceSchema, server: z.string().optional(), definition: z.unknown() })
  ),
  components: z.array(z.object({ kind: z.string(), name: z.string(), hash: z.string() })),
  limits: z.object({
    maxSteps: z.int().positive().optional(),
    maxTurns: z.int().positive().optional(),
    timeoutMs: z.int().positive().optional(),
    maxCostUsd: z.number().positive().optional()
  }),
  extra: z.record(z.string(), z.unknown()).optional()
})

export type SystemConfig = z.infer<typeof systemConfigSchema>
