import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

export type WorkspaceDiff = {
  added: Record<string, string>
  removed: string[]
  changed: Record<string, { before: string; after: string }>
}

export type Workspace = {
  dir: string
  diff: () => Promise<WorkspaceDiff>
  dispose: () => Promise<void>
}

const readTree = async (root: string): Promise<Map<string, string>> => {
  const files = new Map<string, string>()
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(path)
      } else if (entry.isFile()) {
        files.set(relative(root, path), await readFile(path, 'utf8'))
      }
    }
  }
  await walk(root)
  return files
}

export const createWorkspace = async (files: Record<string, string>): Promise<Workspace> => {
  const dir = await mkdtemp(join(tmpdir(), 'engram-workspace-'))
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, path)
    if (relative(dir, target).startsWith('..')) {
      throw new Error(`workspace file '${path}' is outside the workspace`)
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  const initial = new Map(Object.entries(files).map(([path, content]) => [join(path), content]))
  return {
    dir,
    diff: async () => {
      const current = await readTree(dir)
      const result: WorkspaceDiff = { added: {}, removed: [], changed: {} }
      for (const [path, content] of current) {
        const before = initial.get(path)
        if (before === undefined) {
          result.added[path] = content
        } else if (before !== content) {
          result.changed[path] = { before, after: content }
        }
      }
      result.removed = [...initial.keys()].filter((path) => !current.has(path)).toSorted()
      return result
    },
    dispose: () => rm(dir, { recursive: true, force: true })
  }
}
