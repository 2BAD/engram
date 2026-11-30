import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Io, Values } from '~/cli/context.ts'

const templatesDir = fileURLToPath(new URL('../../templates', import.meta.url))

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

const files = async (dir: string): Promise<string[]> =>
  (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .toSorted()

const dependencies = async (template: string): Promise<Record<string, string>> => {
  const own = JSON.parse(await readFile(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as {
    version: string
    peerDependencies: Record<string, string>
  }
  const base = { '@2bad/engram': `^${own.version}`, tsx: '^4.23.0', zod: own.peerDependencies['zod'] ?? '^4.6.0' }
  const ai = { ai: own.peerDependencies['ai'] ?? '^7.0.0', '@ai-sdk/anthropic': '^4.0.0' }
  if (template.startsWith('mcp-')) {
    return { ...base, ...ai, '@2bad/engram-mcp': `^${own.version}` }
  }
  if (template.startsWith('skill-')) {
    return { ...base, '@2bad/engram-skills': `^${own.version}`, '@anthropic-ai/claude-agent-sdk': '^0.3.332' }
  }
  return { ...base, ...ai }
}

export const init = async (io: Io, _values: Values, [template]: string[]): Promise<void> => {
  const available = (await readdir(templatesDir)).toSorted()
  if (template === undefined || !available.includes(template)) {
    throw new Error(`choose a template: engram init <${available.join('|')}>`)
  }
  const source = join(templatesDir, template)
  const written: string[] = []
  const skipped: string[] = []
  for (const file of await files(source)) {
    const target = join(io.cwd, file)
    if (await exists(target)) {
      skipped.push(file)
      continue
    }
    await mkdir(join(target, '..'), { recursive: true })
    await copyFile(join(source, file), target)
    written.push(file)
  }
  const manifest = join(io.cwd, 'package.json')
  if (await exists(manifest)) {
    skipped.push('package.json')
  } else {
    await writeFile(
      manifest,
      `${JSON.stringify(
        {
          name: basename(io.cwd),
          private: true,
          type: 'module',
          engram: { nodeArgs: ['--import', 'tsx'] },
          devDependencies: await dependencies(template)
        },
        null,
        2
      )}\n`
    )
    written.push('package.json')
  }
  io.out(
    io.json
      ? JSON.stringify({ template, written, skipped })
      : [
          `created ${written.length} files from the ${template} template${skipped.length === 0 ? '' : `, kept ${skipped.length} existing: ${skipped.join(', ')}`}`,
          skipped.includes('package.json')
            ? 'add "engram": { "nodeArgs": ["--import", "tsx"] } to package.json and the dependencies the config imports'
            : 'next: install the dependencies, set ANTHROPIC_API_KEY, then read GUIDE.md and run engram validate'
        ].join('\n')
  )
}
