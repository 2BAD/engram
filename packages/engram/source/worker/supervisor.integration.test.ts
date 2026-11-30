import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Span } from '~/trial.ts'
import {
  createPool,
  resolveWorker,
  startWorker,
  type Worker,
  WorkerFailure,
  type WorkerOptions
} from '~/worker/supervisor.ts'

const repo = resolve(import.meta.dirname, '..', '..')
const root = join(repo, 'fixtures', 'project')

const options = (config = 'engram.config.ts'): WorkerOptions => ({
  root,
  configPath: join(root, config),
  nodeArgs: ['--import', 'tsx'],
  workerPath: join(repo, 'source', 'worker', 'main.ts')
})

const started: Worker[] = []
const start = (config?: string): Worker => {
  const worker = startWorker(options(config))
  started.push(worker)
  return worker
}

afterEach(() => {
  for (const worker of started.splice(0)) {
    worker.stop()
  }
})

const trial = (subject: string) =>
  ({ type: 'trial', task: 'greeting', subject, input: { name: 'Ada' }, seed: 1, timeoutMs: 5000 }) as const

describe('startWorker', () => {
  it('loads a TypeScript config and describes its tasks', async () => {
    const worker = start()
    await worker.ready
    const response = await worker.request({ type: 'describe' })
    expect(response).toMatchObject({ type: 'described', tasks: [{ name: 'greeting' }] })
  })

  it('runs a trial and keeps subject stdout out of the channel', async () => {
    const worker = start()
    await worker.ready
    const spans: Span[] = []
    const response = await worker.request(trial('greet'), {
      onEvent: (event) => {
        if (event.type === 'span') {
          spans.push(event.span)
        }
      }
    })
    expect(response).toMatchObject({ type: 'result', output: { greeting: 'Hello, Ada' }, stopReason: 'done' })
    expect(spans.map((span) => span.name)).toEqual(['greet'])
    expect(worker.logs().stdout).toContain('subject output on stdout')
  })

  it('reports a worker that exits during a trial as a crash', async () => {
    const worker = start()
    await worker.ready
    const failing = worker.request(trial('exits'))
    await expect(failing).rejects.toBeInstanceOf(WorkerFailure)
    await expect(failing).rejects.toMatchObject({ kind: 'crash', message: 'worker exited (code 3, signal none)' })
    await expect(worker.request({ type: 'describe' })).rejects.toThrow('worker is not running')
  })

  it('kills a worker that does not reply in time', async () => {
    const worker = start()
    await worker.ready
    await expect(worker.request(trial('hangs'), { timeoutMs: 300 })).rejects.toMatchObject({ kind: 'timeout' })
  })

  it('reports a config that fails to load as a startup failure', async () => {
    const worker = start('broken.config.ts')
    await expect(worker.ready).rejects.toMatchObject({
      kind: 'startup',
      message: expect.stringContaining('the default export must be an object with a tasks array')
    })
  })
})

describe('createPool', () => {
  it('replaces a crashed worker and keeps serving requests', async () => {
    const pool = createPool(options(), 1)
    try {
      await expect(pool.request(trial('exits'))).rejects.toBeInstanceOf(WorkerFailure)
      await expect(pool.request(trial('greet'))).resolves.toMatchObject({ output: { greeting: 'Hello, Ada' } })
    } finally {
      pool.stop()
    }
  })

  it('runs requests concurrently up to the pool size', async () => {
    const pool = createPool(options(), 2)
    try {
      const results = await Promise.all([1, 2, 3].map(() => pool.request(trial('greet'))))
      expect(results.every((result) => result.type === 'result')).toBe(true)
    } finally {
      pool.stop()
    }
  })

  it('passes startup failures to the caller', async () => {
    const pool = createPool(options('broken.config.ts'), 1)
    try {
      await expect(pool.request({ type: 'describe' })).rejects.toMatchObject({ kind: 'startup' })
    } finally {
      pool.stop()
    }
  })
})

describe('resolveWorker', () => {
  it('reads node args and finds the worker in the project install', async () => {
    const project = await mkdtemp(join(tmpdir(), 'engram-project-'))
    try {
      await writeFile(join(project, 'package.json'), JSON.stringify({ engram: { nodeArgs: ['--import', 'tsx'] } }))
      await mkdir(join(project, 'node_modules', '@2bad'), { recursive: true })
      await symlink(repo, join(project, 'node_modules', '@2bad', 'engram'))
      const resolved = await resolveWorker(project)
      expect(resolved.nodeArgs).toEqual(['--import', 'tsx'])
      expect(resolved.workerPath).toBe(join(repo, 'build', 'worker', 'main.js'))
    } finally {
      await rm(project, { recursive: true, force: true })
    }
  })

  it('rejects node args that are not strings', async () => {
    const project = await mkdtemp(join(tmpdir(), 'engram-project-'))
    try {
      await writeFile(join(project, 'package.json'), JSON.stringify({ engram: { nodeArgs: '--import tsx' } }))
      await expect(resolveWorker(project)).rejects.toThrow('engram.nodeArgs must be an array of strings')
    } finally {
      await rm(project, { recursive: true, force: true })
    }
  })
})
