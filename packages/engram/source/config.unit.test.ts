import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from '~/config.ts'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'engram-config-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const write = async (source: string): Promise<string> => {
  const path = join(root, `config-${Math.random().toString(36).slice(2)}.mjs`)
  await writeFile(path, source)
  return path
}

const check = (name: string, needs: string[] = []) =>
  `{ name: '${name}', needs: ${JSON.stringify(needs)}, run: () => [] }`

describe('loadConfig', () => {
  it('loads the default export', async () => {
    const path = await write(`export default { tasks: [{ name: 'a', checks: [${check('x')}] }] }`)
    expect((await loadConfig(path)).tasks[0]?.name).toBe('a')
  })

  it('rejects a default export without tasks', async () => {
    const path = await write('export default { task: [] }')
    await expect(loadConfig(path)).rejects.toThrow('the default export must be an object with a tasks array')
  })

  it('rejects duplicate task names', async () => {
    const path = await write(`export default { tasks: [{ name: 'a', checks: [] }, { name: 'a', checks: [] }] }`)
    await expect(loadConfig(path)).rejects.toThrow("duplicate task name 'a'")
  })

  it('rejects tasks not created with task()', async () => {
    const path = await write(`export default { tasks: [{ name: 'a', checks: () => [] }] }`)
    await expect(loadConfig(path)).rejects.toThrow("task 'a' was not created with task()")
  })

  it('rejects broken check dependencies', async () => {
    const path = await write(`export default { tasks: [{ name: 'a', checks: [${check('x', ['y'])}] }] }`)
    await expect(loadConfig(path)).rejects.toThrow("task 'a': check 'x' needs unknown check 'y'")
  })
})

describe('loadConfig settings', () => {
  it('rejects invalid prices and concurrency', async () => {
    const prices = await write("export default { tasks: [], prices: { 'a:b': { input: -1, output: 1 } } }")
    await expect(loadConfig(prices)).rejects.toThrow('invalid prices')
    const concurrency = await write("export default { tasks: [], concurrency: { 'a:b': 0 } }")
    await expect(loadConfig(concurrency)).rejects.toThrow('invalid concurrency')
  })
})
