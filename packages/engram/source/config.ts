import type { Experimental_DecisionProviderRegistry, ProviderRegistryProvider } from 'ai'
import { extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { type Prices, pricesSchema } from '~/pricing.ts'
import { orderChecks } from '~/scoring.ts'
import type { Task } from '~/task.ts'

// oxlint-disable-next-line typescript/no-explicit-any
export type AnyTask = Task<any, any>

export type EngramConfig = {
  tasks: AnyTask[]
  models?: ProviderRegistryProvider | Experimental_DecisionProviderRegistry
  prices?: Prices
  concurrency?: Record<string, number>
}

const isConfig = (value: unknown): value is EngramConfig =>
  value !== null && typeof value === 'object' && Array.isArray((value as { tasks?: unknown }).tasks)

const importConfig = async (path: string): Promise<unknown> => {
  try {
    return (await import(pathToFileURL(path).href)).default
  } catch (error) {
    const missing = /^Cannot find module '([^']+)'/.exec((error as Error).message)?.[1]
    if (
      (error as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND' &&
      missing !== undefined &&
      extname(missing) === ''
    ) {
      throw new Error(
        `${(error as Error).message}: import local files with their .ts extension, or load tsx with "engram": { "nodeArgs": ["--import", "tsx"] } in package.json`
      )
    }
    throw error
  }
}

export const loadConfig = async (path: string): Promise<EngramConfig> => {
  const loaded = await importConfig(path)
  if (!isConfig(loaded)) {
    throw new Error(`${path}: the default export must be an object with a tasks array`)
  }
  if (loaded.prices !== undefined) {
    const prices = pricesSchema.safeParse(loaded.prices)
    if (!prices.success) {
      throw new Error(`${path}: invalid prices: ${z.prettifyError(prices.error)}`)
    }
  }
  const concurrency = z.record(z.string(), z.int().positive()).optional().safeParse(loaded.concurrency)
  if (!concurrency.success) {
    throw new Error(`${path}: invalid concurrency: ${z.prettifyError(concurrency.error)}`)
  }
  const names = new Set<string>()
  for (const task of loaded.tasks) {
    if (names.has(task.name)) {
      throw new Error(`${path}: duplicate task name '${task.name}'`)
    }
    names.add(task.name)
    if (!Array.isArray(task.checks)) {
      throw new Error(`${path}: task '${task.name}' was not created with task()`)
    }
    try {
      orderChecks(task.checks)
    } catch (error) {
      throw new Error(`${path}: task '${task.name}': ${(error as Error).message}`)
    }
  }
  return loaded
}
