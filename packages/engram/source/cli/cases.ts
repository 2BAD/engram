import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { appendCases, mapRows, parseRows, promotedRows } from '~/cases.ts'
import { type Io, loadRun, runsDir, type Values } from '~/cli/context.ts'
import { resolveRun } from '~/store.ts'

const target = (io: Io, values: Values): string => {
  if (values.to === undefined) {
    throw new Error('choose the suite file to write with --to <suite>.jsonl')
  }
  return resolve(io.cwd, values.to)
}

export const cases = async (io: Io, values: Values, [action, argument]: string[]): Promise<void> => {
  if (action === 'import' && argument !== undefined) {
    const file = resolve(io.cwd, argument)
    const rows = mapRows(parseRows(await readFile(file, 'utf8'), file), {
      input: values['input-field'] ?? 'input',
      ...(values['id-field'] === undefined ? {} : { id: values['id-field'] }),
      ...(values['expected-field'] === undefined ? {} : { expected: values['expected-field'] })
    })
    const result = await appendCases(target(io, values), rows)
    io.out(
      io.json ? JSON.stringify(result) : `imported ${result.added} cases, skipped ${result.skipped} with existing ids`
    )
    return
  }
  if (action === 'promote') {
    const dir = runsDir(io, values)
    const run = await loadRun(join(dir, await resolveRun(dir, argument ?? '@')), values['score-set'])
    const result = await appendCases(target(io, values), promotedRows(run.trials, run.records))
    io.out(
      io.json
        ? JSON.stringify(result)
        : `promoted ${result.added} failing cases, skipped ${result.skipped} already in the suite; add their labels before relying on them`
    )
    return
  }
  throw new Error(
    'usage: engram cases import <file> --to <suite>.jsonl | engram cases promote <run> --to <suite>.jsonl'
  )
}
