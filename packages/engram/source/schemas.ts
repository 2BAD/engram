import { z } from 'zod'
import { baselineSchema } from '~/baseline.ts'
import { caseSchema } from '~/case.ts'
import { scoreSchema } from '~/score.ts'
import { runMetaSchema, scoreRecordSchema } from '~/store.ts'
import { systemConfigSchema } from '~/system-config.ts'
import { trialSchema } from '~/trial.ts'

export const jsonSchemas = (): Record<string, unknown> => ({
  case: z.toJSONSchema(caseSchema, { io: 'input', unrepresentable: 'any' }),
  trial: z.toJSONSchema(trialSchema, { unrepresentable: 'any' }),
  score: z.toJSONSchema(scoreSchema, { unrepresentable: 'any' }),
  scoreRecord: z.toJSONSchema(scoreRecordSchema, { unrepresentable: 'any' }),
  runMeta: z.toJSONSchema(runMetaSchema, { unrepresentable: 'any' }),
  systemConfig: z.toJSONSchema(systemConfigSchema, { unrepresentable: 'any' }),
  baseline: z.toJSONSchema(baselineSchema, { unrepresentable: 'any' })
})
