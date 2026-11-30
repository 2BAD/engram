import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { Subject, TrialContext } from '~/subject.ts'
import type { SystemConfig } from '~/system-config.ts'
import { spanSchema } from '~/trial.ts'

export type CommandSubjectOptions = {
  cmd: [string, ...string[]]
  cwd?: string
  env?: Record<string, string>
  describe?: () => SystemConfig
}

const defaultDescribe = (cmd: string[]) => (): SystemConfig => ({
  runtime: { name: cmd.join(' ') },
  models: [],
  prompts: {},
  tools: [],
  components: [],
  limits: {}
})

const tail = (text: string): string => (text.length > 2000 ? `...${text.slice(-2000)}` : text)

const readTrace = async <Input>(path: string, ctx: TrialContext<Input>): Promise<void> => {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return
  }
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') {
      continue
    }
    const result = spanSchema.safeParse(JSON.parse(line))
    if (!result.success) {
      throw new Error(`ENGRAM_TRACE line ${index + 1} is not a valid span: ${z.prettifyError(result.error)}`)
    }
    ctx.record(result.data)
  }
}

type Finished = { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }

const execute = (options: CommandSubjectOptions, input: string, env: Record<string, string>, signal: AbortSignal) =>
  new Promise<Finished>((resolve, reject) => {
    const [command, ...args] = options.cmd
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
      signal
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', reject)
    child.on('close', (code, closeSignal) => resolve({ code, signal: closeSignal, stdout, stderr }))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })

const runOnce = async <Input, Output>(
  options: CommandSubjectOptions,
  ctx: TrialContext<Input>,
  stdin: unknown,
  turn: number
): Promise<Output> => {
  const directory = await mkdtemp(join(tmpdir(), 'engram-trial-'))
  try {
    const trace = join(directory, 'trace.jsonl')
    const env: Record<string, string> = {
      ENGRAM_TRACE: trace,
      ENGRAM_SEED: String(ctx.seed),
      ENGRAM_TURN: String(turn)
    }
    if (ctx.fixtures !== undefined) {
      env['ENGRAM_FIXTURES'] = join(directory, 'fixtures.json')
      await writeFile(env['ENGRAM_FIXTURES'], JSON.stringify(ctx.fixtures))
    }
    const finished = await execute(options, JSON.stringify(stdin), env, ctx.signal)
    await readTrace(trace, ctx)
    if (finished.code !== 0) {
      const how = finished.signal === null ? `code ${finished.code}` : `signal ${finished.signal}`
      throw new Error(`subject exited with ${how}${finished.stderr === '' ? '' : `\n${tail(finished.stderr)}`}`)
    }
    const text = finished.stdout.trim()
    if (text === '') {
      throw new Error('subject wrote nothing to stdout')
    }
    try {
      return JSON.parse(text) as Output
    } catch {
      throw new Error(`subject stdout is not one JSON document: ${text.slice(0, 200)}`)
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export const commandSubject = <Input = unknown, Output = unknown>(
  options: CommandSubjectOptions
): Subject<Input, Output> => ({
  describe: options.describe ?? defaultDescribe(options.cmd),
  start: async (ctx) => {
    const history: { user: unknown; reply: Output }[] = []
    return {
      send: async (message) => {
        const stdin = history.length === 0 ? message : { history, message }
        const reply = await runOnce<Input, Output>(options, ctx, stdin, history.length)
        history.push({ user: message, reply })
        return { output: reply }
      },
      close: async () => {}
    }
  }
})
