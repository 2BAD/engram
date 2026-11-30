import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Span, TrialContext } from '@2bad/engram'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentMessage } from '~/adapter.ts'

const calls: { prompt: string; options: Record<string, unknown> }[] = []
let script: AgentMessage[] = []
let closed = 0

let failure: Error | undefined

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (params: { prompt: string; options: Record<string, unknown> }) => {
    calls.push(params)
    const messages = script
    async function* stream() {
      for (const message of messages) {
        if (message.type === 'write') {
          await writeFile(join(String(params.options['cwd']), 'CHANGELOG.md'), '## [Unreleased]\n')
          continue
        }
        yield message
      }
      if (failure !== undefined) {
        throw failure
      }
    }
    const generator = stream()
    return Object.assign(generator, {
      close: () => {
        closed++
      }
    })
  }
}))

const { skillSubject, discoverSkills } = await import('~/skill.ts')

let skillsDir: string

beforeEach(async () => {
  skillsDir = await mkdtemp(join(tmpdir(), 'engram-skills-'))
  for (const name of ['changelog', 'release-notes']) {
    await mkdir(join(skillsDir, name, 'templates'), { recursive: true })
    await writeFile(join(skillsDir, name, 'SKILL.md'), `---\nname: ${name}\n---\nUse ${name}.\n`)
    await writeFile(join(skillsDir, name, 'templates', 'entry.md'), 'entry')
  }
  await mkdir(join(skillsDir, 'not-a-skill'))
  calls.length = 0
  closed = 0
  failure = undefined
})

afterEach(async () => {
  await rm(skillsDir, { recursive: true, force: true })
})

const assistant = (id: string, content: unknown[], usage = { input_tokens: 10, output_tokens: 3 }) =>
  ({ type: 'assistant', message: { id, model: 'claude-haiku-5-5', content, usage } }) as AgentMessage

const loadSkill = [
  { type: 'system', subtype: 'init', claude_code_version: '2.1.332' },
  assistant('m1', [
    { type: 'thinking', thinking: '' },
    { type: 'tool_use', id: 't1', name: 'Skill', input: { skill: 'changelog', args: 'v2' } }
  ]),
  {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Launching skill: changelog' }] }
  },
  { type: 'user', isSynthetic: true, message: { content: [{ type: 'text', text: 'Base directory for this skill' }] } },
  assistant('m2', [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: 'CHANGELOG.md' } }]),
  { type: 'write' },
  {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'denied', is_error: true }] }
  },
  assistant('m3', [{ type: 'text', text: 'Added the entry.' }]),
  {
    type: 'result',
    subtype: 'success',
    result: 'Added the entry.',
    modelUsage: {
      'claude-haiku-5-5': { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 50, cacheCreationInputTokens: 5 }
    }
  }
] as AgentMessage[]

const run = async (subject: ReturnType<typeof skillSubject>, fixtures?: Record<string, unknown>) => {
  const spans: Span[] = []
  const snapshots: Record<string, unknown> = {}
  const stops: string[] = []
  const ctx: TrialContext<{ prompt: string }> = {
    input: { prompt: 'add a changelog entry' },
    ...(fixtures === undefined ? {} : { fixtures }),
    seed: 0,
    now: () => 0,
    id: () => 'id',
    signal: new AbortController().signal,
    model: () => {
      throw new Error('unused')
    },
    record: (span) => spans.push(span),
    audit: () => {},
    snapshot: (name, value) => {
      snapshots[name] = value
    },
    stop: (reason) => stops.push(reason)
  }
  const session = await subject.start(ctx)
  const reply = await session.send(ctx.input)
  await session.close()
  return { output: reply.output, spans, snapshots, stops }
}

describe('discoverSkills', () => {
  it('finds directories with a SKILL.md', () => {
    expect([...discoverSkills(skillsDir).keys()]).toEqual(['changelog', 'release-notes'])
  })
})

describe('skillSubject', () => {
  it('runs with the target enabled, records skill loads, tools and final usage', async () => {
    script = loadSkill
    const subject = skillSubject({ skillsDir, target: 'changelog', mode: 'on', model: 'claude-haiku-5-5', maxTurns: 4 })
    const { output, spans, snapshots } = await run(subject, { files: { 'CHANGELOG.md': '# Changelog\n' } })
    expect(output).toEqual({ text: 'Added the entry.', loadedSkills: ['changelog'], decision: 'changelog' })
    expect(calls[0]?.options).toMatchObject({
      skills: ['changelog', 'release-notes'],
      settingSources: ['project'],
      strictMcpConfig: true,
      maxTurns: 4
    })
    expect(spans.filter((span) => span.kind === 'model' && span.usage !== undefined)).toEqual([
      expect.objectContaining({
        name: 'anthropic:claude-haiku-5-5',
        usage: { input: 100, output: 20, cacheRead: 50, cacheWrite: 5 }
      })
    ])
    expect(spans.find((span) => span.kind === 'component')).toMatchObject({
      name: 'changelog',
      input: 'v2',
      output: 'Launching skill: changelog'
    })
    expect(spans.find((span) => span.kind === 'tool')).toMatchObject({ name: 'Edit', error: 'denied' })
    expect(spans.find((span) => span.name === 'init')?.output).toEqual({ claudeCodeVersion: '2.1.332' })
    expect(snapshots['workspace.diff']).toEqual({
      added: {},
      changed: { 'CHANGELOG.md': { before: '# Changelog\n', after: '## [Unreleased]\n' } },
      removed: []
    })
  })

  it('hides the target when off and forces it through the system prompt', async () => {
    script = [assistant('m1', [{ type: 'text', text: 'done' }])]
    const off = await run(skillSubject({ skillsDir, target: 'changelog', mode: 'off', model: 'm' }))
    expect(calls[0]?.options['skills']).toEqual(['release-notes'])
    expect(off.output).toEqual({ text: 'done', loadedSkills: [], decision: 'none' })
    expect(off.spans[0]).toMatchObject({ kind: 'model', usage: { input: 10, output: 3 } })

    const forced = await run(skillSubject({ skillsDir, target: 'changelog', mode: 'forced', model: 'm' }))
    expect(calls[1]?.options).toMatchObject({
      skills: ['release-notes'],
      systemPrompt: { append: expect.stringContaining('Use changelog.') }
    })
    expect(forced.output.loadedSkills).toEqual(['changelog'])
    expect(forced.spans.find((span) => span.kind === 'component')).toMatchObject({
      name: 'changelog',
      input: { forced: true }
    })
  })

  it('stops at the first skill decision', async () => {
    script = loadSkill
    const { output, stops } = await run(
      skillSubject({ skillsDir, target: 'changelog', mode: 'on', model: 'm', stopAtFirstDecision: true })
    )
    expect(output.decision).toBe('changelog')
    expect(stops).toEqual(['first skill decision'])
    expect(closed).toBe(1)
  })

  it('treats the turn limit as a stop without a decision and rethrows other errors', async () => {
    script = [assistant('m1', [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'CHANGELOG.md' } }])]
    failure = new Error('Claude Code returned an error result: Reached maximum number of turns (3)')
    const { output, stops } = await run(
      skillSubject({ skillsDir, target: 'changelog', mode: 'on', model: 'm', maxTurns: 3 })
    )
    expect(output.decision).toBe('none')
    expect(stops).toEqual(['reached the turn limit'])
    failure = new Error('authentication failed')
    await expect(run(skillSubject({ skillsDir, target: 'changelog', mode: 'on', model: 'm' }))).rejects.toThrow(
      'authentication failed'
    )
  })

  it('describes enabled skills with content hashes', () => {
    const config = skillSubject({
      skillsDir,
      target: 'changelog',
      mode: 'on',
      model: 'claude-haiku-5-5',
      distractors: []
    }).describe()
    expect(config).toMatchObject({
      runtime: { name: 'claude-agent-sdk' },
      models: [{ id: 'anthropic:claude-haiku-5-5' }],
      extra: { mode: 'on' }
    })
    expect(config.components.map((component) => component.name)).toEqual(['changelog'])
  })

  it('rejects unknown targets and bad fixture files', async () => {
    expect(() => skillSubject({ skillsDir, target: 'missing', mode: 'on', model: 'm' })).toThrow("no skill 'missing'")
    script = []
    await expect(
      run(skillSubject({ skillsDir, target: 'changelog', mode: 'on', model: 'm' }), { files: { a: 1 } })
    ).rejects.toThrow('fixtures.files must map file paths to text contents')
  })
})
