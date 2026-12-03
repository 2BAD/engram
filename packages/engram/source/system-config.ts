import { z } from 'zod'

export const systemConfigSchema = z.object({
  runtime: z.object({ name: z.string(), version: z.string().optional() }).optional(),
  models: z.array(z.object({ id: z.string(), params: z.record(z.string(), z.unknown()).optional() })),
  prompts: z.record(z.string(), z.string()),
  tools: z.array(z.object({ name: z.string(), definition: z.unknown() })),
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

export type VariantDescription = Partial<Pick<SystemConfig, 'runtime' | 'components' | 'limits' | 'extra'>>

export const describedConfig = (description: VariantDescription): SystemConfig => ({
  ...(description.runtime === undefined ? {} : { runtime: description.runtime }),
  models: [],
  prompts: {},
  tools: [],
  components: description.components ?? [],
  limits: description.limits ?? {},
  ...(description.extra === undefined ? {} : { extra: description.extra })
})
