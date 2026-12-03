import { appendFile, mkdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { contentHash } from '~/hash.ts'
import type { ScoreRecord } from '~/store.ts'
import type { Trial } from '~/trial.ts'

export type CaseRow = {
  id: string
  input: unknown
  expected?: unknown
  metadata?: Record<string, unknown>
  scenario?: { script: unknown[]; maxTurns: number }
  tags: string[]
  origin: 'imported' | 'promoted'
  labelSource?: 'import'
}

export type FieldMap = { id: string; input: string; expected: string }

const pick = (row: Record<string, unknown>, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined,
      row
    )

export const parseRows = (text: string, file: string): Record<string, unknown>[] => {
  const trimmed = text.trim()
  if (trimmed.startsWith('[')) {
    return JSON.parse(trimmed) as Record<string, unknown>[]
  }
  return trimmed
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line, index) => {
      try {
        return JSON.parse(line) as Record<string, unknown>
      } catch {
        throw new Error(`${file}:${index + 1}: invalid JSON`)
      }
    })
}

export const mapRows = (rows: Record<string, unknown>[], fields: FieldMap): CaseRow[] =>
  rows.map((row, index) => {
    const input = pick(row, fields.input)
    if (input === undefined) {
      throw new Error(`row ${index + 1} has no '${fields.input}' field`)
    }
    const id = pick(row, fields.id)
    const expected = pick(row, fields.expected)
    const { metadata, tags } = row
    if (metadata !== undefined && (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata))) {
      throw new Error(`row ${index + 1}: 'metadata' must be an object`)
    }
    if (tags !== undefined && !(Array.isArray(tags) && tags.every((tag) => typeof tag === 'string'))) {
      throw new Error(`row ${index + 1}: 'tags' must be a list of strings`)
    }
    return {
      id: id === undefined ? `imported-${contentHash(input).slice(0, 12)}` : String(id),
      input,
      ...(expected === undefined ? {} : { expected, labelSource: 'import' as const }),
      ...(metadata === undefined ? {} : { metadata: metadata as Record<string, unknown> }),
      tags: (tags as string[] | undefined) ?? [],
      origin: 'imported'
    }
  })

export const promotedRows = (trials: Trial[], records: ScoreRecord[]): CaseRow[] => {
  const failed = new Set(records.filter((record) => record.verdict === 'fail').map((record) => record.trialId))
  const rows = new Map<string, CaseRow>()
  for (const trial of trials) {
    const subjectFailed = trial.status === 'error'
    if (!failed.has(trial.id) && !subjectFailed) {
      continue
    }
    const input = trial.turns[0]?.user
    if (input === undefined || rows.has(trial.caseId)) {
      continue
    }
    const script = trial.turns.slice(1).map((turn) => turn.user)
    rows.set(trial.caseId, {
      id: `${trial.caseId}-${trial.runId}`,
      input,
      ...(script.length === 0 ? {} : { scenario: { script, maxTurns: trial.turns.length } }),
      tags: ['promoted'],
      origin: 'promoted'
    })
  }
  return [...rows.values()]
}

const existingIds = async (file: string): Promise<Set<string>> => {
  try {
    return new Set(
      (await readFile(file, 'utf8'))
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => String((JSON.parse(line) as { id?: unknown }).id))
    )
  } catch {
    return new Set()
  }
}

export const appendCases = async (file: string, rows: CaseRow[]): Promise<{ added: number; skipped: number }> => {
  if (!file.endsWith('.jsonl')) {
    throw new Error(`${file}: write cases to a .jsonl suite`)
  }
  const ids = await existingIds(file)
  const fresh = rows.filter((row) => {
    if (ids.has(row.id)) {
      return false
    }
    ids.add(row.id)
    return true
  })
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, fresh.map((row) => `${JSON.stringify(row)}\n`).join(''))
  return { added: fresh.length, skipped: rows.length - fresh.length }
}
