import { z } from 'zod'

export const toolSourceSchema = z.enum(['mcp', 'local', 'http'])

export const usageSchema = z.object({
  input: z.int().nonnegative(),
  output: z.int().nonnegative(),
  cacheRead: z.int().nonnegative(),
  cacheWrite: z.int().nonnegative()
})

export const spanSchema = z.object({
  id: z.string(),
  parentId: z.string().optional(),
  kind: z.enum(['model', 'tool', 'agent', 'component', 'user', 'event']),
  name: z.string(),
  startMs: z.number(),
  endMs: z.number(),
  turn: z.int().nonnegative().optional(),
  tool: z
    .object({ source: toolSourceSchema, server: z.string().optional(), replayed: z.boolean().optional() })
    .optional(),
  usage: usageSchema.optional(),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  error: z.string().optional(),
  attributes: z.record(z.string(), z.unknown()).optional()
})

export const auditRecordSchema = z.object({
  id: z.string(),
  source: z.string(),
  ts: z.number(),
  op: z.string(),
  durationMs: z.number().nonnegative().optional(),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
  error: z.string().optional(),
  errorCode: z.int().optional(),
  replayed: z.boolean().optional(),
  spanId: z.string().optional()
})

export const snapshotRefSchema = z.object({
  name: z.string(),
  hash: z.string(),
  bytes: z.int().nonnegative(),
  inline: z.unknown().optional(),
  blob: z.string().optional()
})

export const faultSchema = z.object({
  tool: z.string(),
  call: z.int().positive(),
  kind: z.enum(['throw', 'returns']),
  auditId: z.string()
})

export const trialSchema = z.object({
  schemaVersion: z.literal(2, { error: 'stored by an older engram, rerun it' }),
  id: z.string(),
  runId: z.string(),
  variant: z.string(),
  caseId: z.string(),
  inputHash: z.string(),
  repeat: z.int().nonnegative(),
  seed: z.int(),
  status: z.enum(['ok', 'error', 'infra_error', 'sim_error']),
  stopReason: z.enum(['done', 'stopped', 'max_steps', 'max_turns', 'timeout', 'cost_limit', 'crash']),
  output: z.unknown().optional(),
  turns: z.array(z.object({ index: z.int().nonnegative(), user: z.unknown(), reply: z.unknown() })),
  trace: z.array(spanSchema),
  audit: z.array(auditRecordSchema),
  snapshots: z.array(snapshotRefSchema),
  faults: z.array(faultSchema),
  usage: usageSchema,
  costUsd: z.number().nonnegative().optional(),
  simulatorCostUsd: z.number().nonnegative().optional(),
  latencyMs: z.number().nonnegative(),
  retries: z.int().nonnegative()
})

export type Usage = z.infer<typeof usageSchema>
export type Span = z.infer<typeof spanSchema>
export type AuditRecord = z.infer<typeof auditRecordSchema>
export type Fault = z.infer<typeof faultSchema>
export type SnapshotRef = z.infer<typeof snapshotRefSchema>
export type Trial = z.infer<typeof trialSchema>
