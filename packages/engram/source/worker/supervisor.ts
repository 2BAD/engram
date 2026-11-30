import { type ChildProcess, spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { createSemaphores } from '~/limiter.ts'
import type { Event, Request, Response, TrialEvent } from '~/worker/protocol.ts'

export type WorkerOptions = {
  root: string
  configPath: string
  nodeArgs: string[]
  workerPath: string
  env?: Record<string, string>
  semaphores?: ReturnType<typeof createSemaphores>
}

export type RequestBody = Request extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never

export type RequestOptions = { timeoutMs?: number; onEvent?: (event: TrialEvent) => void }

export class WorkerFailure extends Error {
  readonly kind: 'startup' | 'crash' | 'timeout'
  readonly stderr: string

  constructor(kind: 'startup' | 'crash' | 'timeout', message: string, stderr: string) {
    super(message)
    this.name = 'WorkerFailure'
    this.kind = kind
    this.stderr = stderr
  }
}

const logLimit = 64 * 1024

type Waiter = {
  resolve: (response: Response) => void
  reject: (error: Error) => void
  onEvent?: (event: TrialEvent) => void
  timer?: NodeJS.Timeout
}

export type Worker = {
  ready: Promise<void>
  request: (body: RequestBody, options?: RequestOptions) => Promise<Response>
  logs: () => { stdout: string; stderr: string }
  stop: () => void
}

export const startWorker = (options: WorkerOptions): Worker => {
  const child: ChildProcess = spawn(process.execPath, [...options.nodeArgs, options.workerPath, options.configPath], {
    cwd: options.root,
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...options.env }
  })
  const logs = { stdout: '', stderr: '' }
  const capture = (stream: 'stdout' | 'stderr') => (chunk: Buffer) => {
    logs[stream] = `${logs[stream]}${chunk.toString()}`.slice(-logLimit)
  }
  child.stdout?.on('data', capture('stdout'))
  child.stderr?.on('data', capture('stderr'))

  const waiters = new Map<number, Waiter>()
  const semaphores = options.semaphores ?? createSemaphores()
  const held = new Map<number, string>()
  let nextId = 1
  let exited = false
  let markReady: () => void = () => {}
  let failStartup: (error: Error) => void = () => {}
  const ready = new Promise<void>((resolve, reject) => {
    markReady = resolve
    failStartup = reject
  })

  const channel = child.stdio[3] as Readable & Writable
  createInterface({ input: channel }).on('line', (line) => {
    const message = JSON.parse(line) as Response | Event
    if (message.type === 'ready') {
      markReady()
      return
    }
    if (message.type === 'fatal') {
      failStartup(new WorkerFailure('startup', message.message, logs.stderr))
      return
    }
    if (message.type === 'acquire') {
      held.set(message.slot, message.model)
      void (async () => {
        await semaphores.acquire(message.model, message.limit)
        if (exited) {
          semaphores.release(message.model)
          return
        }
        channel.write(`${JSON.stringify({ type: 'granted', slot: message.slot })}\n`)
      })()
      return
    }
    if (message.type === 'release') {
      const model = held.get(message.slot)
      held.delete(message.slot)
      if (model !== undefined) {
        semaphores.release(model)
      }
      return
    }
    const waiter = waiters.get(message.id)
    if (waiter === undefined) {
      return
    }
    if (
      message.type === 'span' ||
      message.type === 'audit' ||
      message.type === 'snapshot' ||
      message.type === 'fault'
    ) {
      waiter.onEvent?.(message)
      return
    }
    waiters.delete(message.id)
    clearTimeout(waiter.timer)
    waiter.resolve(message)
  })

  child.on('exit', (code, signal) => {
    exited = true
    for (const model of held.values()) {
      semaphores.release(model)
    }
    held.clear()
    const reason = `worker exited (code ${code ?? 'none'}, signal ${signal ?? 'none'})`
    failStartup(new WorkerFailure('startup', reason, logs.stderr))
    for (const [id, waiter] of waiters) {
      waiters.delete(id)
      clearTimeout(waiter.timer)
      waiter.reject(new WorkerFailure('crash', reason, logs.stderr))
    }
  })

  const request = (body: RequestBody, requestOptions: RequestOptions = {}): Promise<Response> =>
    new Promise((resolve, reject) => {
      if (exited) {
        reject(new WorkerFailure('crash', 'worker is not running', logs.stderr))
        return
      }
      const id = nextId++
      const waiter: Waiter = {
        resolve,
        reject,
        ...(requestOptions.onEvent === undefined ? {} : { onEvent: requestOptions.onEvent })
      }
      if (requestOptions.timeoutMs !== undefined) {
        waiter.timer = setTimeout(() => {
          waiters.delete(id)
          child.kill('SIGKILL')
          reject(new WorkerFailure('timeout', `no reply within ${requestOptions.timeoutMs} ms`, logs.stderr))
        }, requestOptions.timeoutMs)
      }
      waiters.set(id, waiter)
      channel.write(`${JSON.stringify({ ...body, id })}\n`)
    })

  return {
    ready,
    request,
    logs: () => ({ ...logs }),
    stop: () => {
      child.kill('SIGKILL')
    }
  }
}

export type Pool = {
  size: number
  request: (body: RequestBody, options?: RequestOptions) => Promise<Response>
  stop: () => void
}

export const createPool = (workerOptions: WorkerOptions, size: number): Pool => {
  const options = { ...workerOptions, semaphores: workerOptions.semaphores ?? createSemaphores() }
  const idle: Worker[] = []
  const all = new Set<Worker>()
  const waiting: ((worker: Worker | undefined) => void)[] = []
  let started = 0

  const acquire = async (): Promise<Worker> => {
    const free = idle.pop()
    if (free !== undefined) {
      return free
    }
    if (started < size) {
      started++
      const worker = startWorker(options)
      all.add(worker)
      try {
        await worker.ready
      } catch (error) {
        started--
        all.delete(worker)
        throw error
      }
      return worker
    }
    const handed = await new Promise<Worker | undefined>((resolve) => waiting.push(resolve))
    return handed ?? acquire()
  }

  const release = (worker: Worker, healthy: boolean): void => {
    if (!healthy) {
      worker.stop()
      all.delete(worker)
      started--
      waiting.shift()?.(undefined)
      return
    }
    const next = waiting.shift()
    if (next === undefined) {
      idle.push(worker)
    } else {
      next(worker)
    }
  }

  return {
    size,
    request: async (body, requestOptions) => {
      const worker = await acquire()
      try {
        const response = await worker.request(body, requestOptions)
        release(worker, true)
        return response
      } catch (error) {
        release(worker, !(error instanceof WorkerFailure))
        throw error
      }
    },
    stop: () => {
      for (const worker of all) {
        worker.stop()
      }
    }
  }
}

const readManifest = async (path: string): Promise<{ engram?: { nodeArgs?: unknown } }> => {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as { engram?: { nodeArgs?: unknown } }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {}
    }
    throw error
  }
}

export const resolveWorker = async (root: string): Promise<{ nodeArgs: string[]; workerPath: string }> => {
  const manifest = await readManifest(join(root, 'package.json'))
  const nodeArgs = manifest.engram?.nodeArgs ?? []
  if (!Array.isArray(nodeArgs) || nodeArgs.some((arg) => typeof arg !== 'string')) {
    throw new Error(`${join(root, 'package.json')}: engram.nodeArgs must be an array of strings`)
  }
  const engramManifest = createRequire(join(root, 'package.json')).resolve('@2bad/engram/package.json')
  return { nodeArgs: nodeArgs as string[], workerPath: join(dirname(engramManifest), 'build', 'worker', 'main.js') }
}
