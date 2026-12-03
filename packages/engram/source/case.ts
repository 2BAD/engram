import { z } from 'zod'
import { contentHash } from '~/hash.ts'

export const faultRuleSchema = z
  .object({
    tool: z.string().min(1),
    call: z.union([z.int().positive(), z.literal('*')]),
    throw: z.string().optional(),
    returns: z.unknown().optional()
  })
  .refine(
    (rule) => (rule.throw === undefined) !== (rule.returns === undefined),
    'a fault needs one of throw or returns'
  )

export type FaultRule = z.infer<typeof faultRuleSchema>

export const scenarioSchema = z.object({
  instructions: z.string().min(1).optional(),
  script: z.array(z.unknown()).optional(),
  maxTurns: z.int().positive()
})

export type Scenario = z.infer<typeof scenarioSchema>

export const caseSchema = z.object({
  id: z.string().min(1),
  input: z.unknown().refine((value) => value !== undefined, 'input is required'),
  expected: z.unknown().optional(),
  rubric: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
  fixtures: z.record(z.string(), z.unknown()).optional(),
  faults: z.array(faultRuleSchema).optional(),
  scenario: scenarioSchema.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  tags: z.array(z.string()).default([]),
  split: z.enum(['dev', 'test', 'holdout']).optional(),
  labelSource: z.enum(['human', 'judge', 'classifier', 'import']).optional(),
  origin: z.enum(['written', 'imported', 'promoted']).optional()
})

export type Case = z.infer<typeof caseSchema>

export const hashCase = (testCase: Case): { inputHash: string; labelHash: string } => ({
  inputHash: contentHash({
    input: testCase.input,
    fixtures: testCase.fixtures,
    faults: testCase.faults,
    scenario: testCase.scenario
  }),
  labelHash: contentHash({ expected: testCase.expected, rubric: testCase.rubric })
})
