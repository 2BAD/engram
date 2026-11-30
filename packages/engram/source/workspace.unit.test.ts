import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createWorkspace } from '~/workspace.ts'

describe('createWorkspace', () => {
  it('seeds files and reports what changed', async () => {
    const workspace = await createWorkspace({ 'CHANGELOG.md': '# Changelog\n', 'src/a.ts': 'a', 'old.txt': 'x' })
    try {
      expect(await readFile(join(workspace.dir, 'src/a.ts'), 'utf8')).toBe('a')
      await writeFile(join(workspace.dir, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n')
      await mkdir(join(workspace.dir, 'docs'))
      await writeFile(join(workspace.dir, 'docs/new.md'), 'new')
      await rm(join(workspace.dir, 'old.txt'))
      expect(await workspace.diff()).toEqual({
        added: { 'docs/new.md': 'new' },
        removed: ['old.txt'],
        changed: { 'CHANGELOG.md': { before: '# Changelog\n', after: '# Changelog\n\n## [Unreleased]\n' } }
      })
    } finally {
      await workspace.dispose()
    }
    await expect(stat(workspace.dir)).rejects.toThrow('ENOENT')
  })

  it('refuses files outside the workspace', async () => {
    await expect(createWorkspace({ '../escape.txt': 'x' })).rejects.toThrow('outside the workspace')
  })
})
