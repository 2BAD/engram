import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { contentHash, createWorkspace, type Subject, type SystemConfig } from '@2bad/engram'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { type AgentMessage, createAdapter } from '~/adapter.ts'

export type SkillMode = 'off' | 'on' | 'forced'

const maxTurns = /maximum number of turns/i

export type SkillSubjectOptions = {
  skillsDir: string
  target: string
  mode: SkillMode
  model: string
  distractors?: string[]
  maxTurns?: number
  stopAtFirstDecision?: boolean
}

export type SkillReply = { text: string; loadedSkills: string[]; decision: string }

const readTree = (root: string): Record<string, string> => {
  const files: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(path)
      } else if (entry.isFile()) {
        files[relative(root, path)] = readFileSync(path, 'utf8')
      }
    }
  }
  walk(root)
  return files
}

export const discoverSkills = (skillsDir: string): Map<string, Record<string, string>> => {
  const skills = new Map<string, Record<string, string>>()
  for (const name of readdirSync(skillsDir).toSorted()) {
    const dir = join(skillsDir, name)
    if (statSync(dir).isDirectory() && readdirSync(dir).includes('SKILL.md')) {
      skills.set(name, readTree(dir))
    }
  }
  return skills
}

const sdkVersion = (): string => {
  const entry = fileURLToPath(import.meta.resolve('@anthropic-ai/claude-agent-sdk'))
  const manifest = JSON.parse(readFileSync(join(dirname(entry), 'package.json'), 'utf8')) as { version: string }
  return manifest.version
}

const fixtureFiles = (fixtures: Record<string, unknown> | undefined): Record<string, string> => {
  const files = fixtures?.['files']
  if (files === undefined) {
    return {}
  }
  if (files === null || typeof files !== 'object' || Object.values(files).some((value) => typeof value !== 'string')) {
    throw new Error('fixtures.files must map file paths to text contents')
  }
  return files as Record<string, string>
}

const withoutSkills = <T>(diff: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(diff).filter(([path]) => !path.startsWith('.claude/')))

export const skillSubject = (options: SkillSubjectOptions): Subject<{ prompt: string }, SkillReply> => {
  const skills = discoverSkills(options.skillsDir)
  const target = skills.get(options.target)
  if (target === undefined) {
    throw new Error(`no skill '${options.target}' in ${options.skillsDir}`)
  }
  const distractors = options.distractors ?? [...skills.keys()].filter((name) => name !== options.target)
  const enabled = options.mode === 'on' ? [options.target, ...distractors] : distractors

  const describe = (): SystemConfig => ({
    runtime: { name: 'claude-agent-sdk', version: sdkVersion() },
    models: [{ role: 'agent', id: `anthropic:${options.model}` }],
    prompts: options.mode === 'forced' ? { append: target['SKILL.md'] ?? '' } : {},
    tools: [],
    components: enabled.map((name) => ({ kind: 'skill', name, hash: contentHash(skills.get(name)) })),
    limits: options.maxTurns === undefined ? {} : { maxTurns: options.maxTurns },
    extra: { mode: options.mode, target: options.target }
  })

  return {
    describe,
    start: async (ctx) => ({
      send: async () => {
        const installed = Object.fromEntries(
          [...skills].flatMap(([name, files]) =>
            Object.entries(files).map(([path, content]) => [join('.claude', 'skills', name, path), content])
          )
        )
        const workspace = await createWorkspace({ ...fixtureFiles(ctx.fixtures), ...installed })
        const adapter = createAdapter(ctx)
        if (options.mode === 'forced') {
          adapter.forced(options.target)
        }
        const abortController = new AbortController()
        ctx.signal.addEventListener('abort', () => abortController.abort())
        const run = query({
          prompt: ctx.input.prompt,
          options: {
            cwd: workspace.dir,
            model: options.model,
            settingSources: ['project'],
            strictMcpConfig: true,
            skills: enabled,
            persistSession: false,
            permissionMode: 'acceptEdits',
            abortController,
            env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
            systemPrompt: {
              type: 'preset',
              preset: 'claude_code',
              ...(options.mode === 'forced' ? { append: target['SKILL.md'] ?? '' } : {})
            },
            ...(options.maxTurns === undefined ? {} : { maxTurns: options.maxTurns })
          }
        })
        try {
          for await (const message of run) {
            const decided = adapter.handle(message as AgentMessage)
            if (decided && options.stopAtFirstDecision === true) {
              ctx.stop('first skill decision')
              run.close()
              break
            }
          }
        } catch (error) {
          if (!maxTurns.test((error as Error).message)) {
            throw error
          }
          ctx.stop('reached the turn limit')
        } finally {
          const diff = await workspace.diff()
          ctx.snapshot('workspace.diff', {
            added: withoutSkills(diff.added),
            changed: withoutSkills(diff.changed),
            removed: diff.removed.filter((path) => !path.startsWith('.claude/'))
          })
          await workspace.dispose()
        }
        const outcome = adapter.finish()
        return {
          output: { text: outcome.text, loadedSkills: outcome.loadedSkills, decision: outcome.decision ?? 'none' },
          done: true
        }
      },
      close: async () => {}
    })
  }
}
