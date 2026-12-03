import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Io } from '~/cli/context.ts'
import { main } from '~/cli/main.ts'
import { decodeOtlp, parseOtlpJson } from '~/otel.ts'

const repo = resolve(import.meta.dirname, '..', '..')
const root = join(repo, 'fixtures', 'project')

let runs: string
let out: string[]
let err: string[]

const io = (json = false): Io => ({
  cwd: root,
  json,
  out: (text) => out.push(text),
  err: (text) => err.push(text),
  worker: { nodeArgs: ['--import', 'tsx'], workerPath: join(repo, 'source', 'worker', 'main.ts') }
})

const engram = (args: string[], json = false) => main([...args, '--runs', runs, '--concurrency', '2'], io(json))

beforeEach(async () => {
  runs = await mkdtemp(join(tmpdir(), 'engram-cli-'))
  out = []
  err = []
})

afterEach(async () => {
  await rm(runs, { recursive: true, force: true })
})

describe('engram cli', () => {
  it('prints usage without a command and fails on an unknown one', async () => {
    expect(await main([], io())).toBe(0)
    expect(out[0]).toContain('usage: engram <command>')
    expect(await main(['launch'], io())).toBe(2)
    expect(err[0]).toContain("unknown command 'launch'")
  })

  it('validates the config and its suites', async () => {
    expect(await engram(['validate'])).toBe(0)
    expect(out[0]).toBe(
      'greeting: basic (2 cases); variants greet, shouts, evidence, exits, hangs, outage, recovers; checks greeting'
    )
  })

  it('runs and scores in one command, rescores, shows and lists a run', async () => {
    expect(await engram(['run', '--variant', 'greet', '-k', '2', '--label', 'first'])).toBe(0)
    expect(out[0]).toMatch(
      /^run #1 \d{8}-\d{9}-[0-9a-f]{4}: 4 trials\n\nrun \S+ {2}task greeting {2}label first {2}k=2\nscore set /
    )
    expect(out[0]).toMatch(/pass rate 50\.0% \[0\.0%, 100\.0%\] \(t, 2 cases\)/)

    expect(await engram(['score', '1'])).toBe(0)
    expect(out[1]).toMatch(/pass rate 50\.0% \[0\.0%, 100\.0%\] \(t, 2 cases\)/)
    expect(out[1]).toContain('pass^2 50.0%')
    expect(out[1]).toContain('greeting: 50.0%')

    expect(await engram(['show'])).toBe(0)
    expect(out[2]).toContain('label first')
    expect(out[2]).toContain('pass rate 50.0%')
    expect(await engram(['show', '--must-pass', 'tag:none'])).toBe(0)
    expect(out.at(-1)).toContain('must-pass (none): all passed every repeat')

    expect(await engram(['list'])).toBe(0)
    expect(out[4]).toMatch(/^#1 {2}\d{8}-\d{9}-[0-9a-f]{4} {2}greeting {2}greet {2}k=2 {2}first$/)
  })

  it('prints JSON when asked', async () => {
    expect(await engram(['run', '--variant', 'greet', '--case', 'greet'], true)).toBe(0)
    const ran = JSON.parse(out[0] ?? '')
    expect(ran).toMatchObject({ shortId: 1, trials: 3, variants: [{ variant: 'greet', trials: 3 }] })
    expect(ran.lints.map((lint: { code: string }) => lint.code)).toEqual(['saturated-suite'])
    expect(ran).toHaveProperty('scoreSetId')
    expect(await engram(['show', '@', '--json'])).toBe(0)
    expect(JSON.parse(out[1] ?? '')).toMatchObject({ scoreSetId: ran.scoreSetId, variants: [{ trials: 3 }] })
  })

  it('checks one variant on one case without storing a run', async () => {
    expect(await engram(['variant', 'check', '--variant', 'greet', '--case', 'shout'])).toBe(0)
    expect(out[0]).toBe('greet on case shout: ok (done), 1 spans\noutput: {"greeting":"Hello, Bob"}')
    expect(await engram(['variant', 'check', '--variant', 'exits'], true)).toBe(1)
    expect(JSON.parse(err[0] ?? '')).toEqual({ error: 'worker exited (code 3, signal none)' })
    expect(await engram(['variant', 'check'])).toBe(1)
    expect(err.at(-1)).toBe(
      'engram: choose one variant with --variant: greet, shouts, evidence, exits, hangs, outage, recovers'
    )
    expect(await engram(['variant'])).toBe(1)
    expect(await engram(['list'])).toBe(0)
    expect(out.at(-1)).toBe('no runs yet')
  })

  it('labels trials by hand and calibrates a check against the labels', async () => {
    const labels = join(runs, 'labels')
    expect(await engram(['run', '--variant', 'greet', '-k', '3'])).toBe(0)
    const answers = ['x', 'p', 's', 'pass', 'f', 'p', 'q']
    const labelling = { ...io(), ask: async () => answers.shift() ?? 'q' }
    expect(await main(['label', '--check', 'greeting', '--labels-dir', labels, '--runs', runs], labelling)).toBe(0)
    expect(out.at(-1)).toBe('\nadded 4 labels for greeting, 4 in total')
    expect(out.some((text) => text.includes('[1/6]') && text.includes('expected:'))).toBe(true)

    expect(await engram(['judge', 'calibrate', 'greeting', '--labels-dir', labels], true)).toBe(0)
    const result = JSON.parse(out.at(-1) ?? '{}')
    expect(result).toMatchObject({ check: 'greeting', labels: 4, noVerdict: 0, all: { n: 4 } })
    expect(result.path).toBe(join(labels, 'greeting.calibration.json'))

    expect(await engram(['judge', 'calibrate', 'greeting', '--labels-dir', labels])).toBe(0)
    expect(out.at(-1)).toContain('fewer than 30 labels')
  })

  it('explains label and calibrate mistakes', async () => {
    expect(await engram(['label', '--check', 'greeting'])).toBe(1)
    expect(err.at(-1)).toBe('engram: labeling needs an interactive terminal')
    expect(await main(['label', '--runs', runs], { ...io(), ask: async () => 'q' })).toBe(1)
    expect(err.at(-1)).toBe('engram: choose the check with --check <name>')
    expect(await engram(['judge', 'calibrate', 'nothing', '--labels-dir', join(runs, 'none')])).toBe(1)
    expect(err.at(-1)).toContain("no labels for 'nothing'")
    expect(await engram(['judge', 'tune'])).toBe(1)
  })

  it('compares variants and runs case by case', async () => {
    expect(await engram(['run', '--variant', 'greet', '--variant', 'shouts', '-k', '2'])).toBe(0)
    expect(await engram(['score', '1'])).toBe(0)
    expect(await engram(['compare', '1'])).toBe(0)
    const text = out.at(-1) ?? ''
    expect(text).toContain('pass rate 50.0% -> 50.0%')
    expect(text).toContain('broken (1): greet')
    expect(text).toContain('fixed (1): shout')
    expect(text).toContain('no difference detected at the 5% level')

    expect(await engram(['run', '--variant', 'shouts'])).toBe(0)
    expect(await engram(['score', '2'])).toBe(0)
    expect(await engram(['compare', '1', '2', '--variant', 'greet', '--variant', 'shouts'], true)).toBe(0)
    expect(JSON.parse(out.at(-1) ?? '{}')).toMatchObject({
      baseline: { variant: 'greet' },
      candidate: { variant: 'shouts' }
    })
    expect(await engram(['compare', '1', '2'])).toBe(1)
    expect(err.at(-1)).toContain('has several variants')
    expect(await engram(['compare', '1', '--variant', 'greet', '--variant', 'shouts', '--variant', 'greet'])).toBe(1)
    expect(err.at(-1)).toBe('engram: compare takes at most two --variant: the baseline, then the candidate')
    expect(await engram(['compare', '2'])).toBe(1)
    expect(err.at(-1)).toContain('has one variant')
  })

  it('compares two score sets of one run', async () => {
    expect(await engram(['run', '-k', '1', '--variant', 'greet'])).toBe(0)
    expect(await engram(['score', '1'])).toBe(0)
    expect(await engram(['score', '1', '--config', 'rescore.config.ts'], true)).toBe(0)
    const relaxed = JSON.parse(out.at(-1) ?? '{}').scoreSetId as string
    expect(await engram(['compare', '1', '--score-sets', `${relaxed},${relaxed}`])).toBe(0)
    expect(out.at(-1)).toContain('agree on 100.0% of 2 trials')
    expect(await engram(['compare', '1', '--score-sets', relaxed])).toBe(1)
  })

  it('fails ci on a must-pass case and writes JUnit and markdown', async () => {
    expect(await engram(['run', '-k', '1', '--variant', 'greet'])).toBe(0)
    expect(await engram(['score', '1'])).toBe(0)
    const junitFile = join(runs, 'ci.xml')
    const markdownFile = join(runs, 'ci.md')
    expect(
      await engram(['ci', '1', '--must-pass', 'tag:critical', '--junit', junitFile, '--markdown', markdownFile])
    ).toBe(1)
    expect(err.at(-1)).toBe('engram: ci failed: must-pass critical')
    expect(out.at(-1)).toContain('| must-pass critical | FAIL | shout on greet passed 0/1 |')
    expect(await readFile(junitFile, 'utf8')).toContain('failures="1"')
    expect(await readFile(markdownFile, 'utf8')).toContain('### engram greeting run')
    expect(await engram(['show', '--must-pass', 'critical'])).toBe(1)
  })

  it('spends one budget on trials and scores', async () => {
    expect(await engram(['run', '--config', 'models.config.ts', '-k', '1', '--max-cost', '0.0001'])).toBe(0)
    expect(out.at(-1)).toContain('stopped at the cost limit with')
    expect(out.at(-1)).toMatch(/scoring stopped at the cost limit with \d+ trials not scored/)
  })

  it('saves a baseline and checks later runs against it in ci', async () => {
    const baselines = join(runs, 'baselines')
    expect(await engram(['run', '-k', '1', '--variant', 'greet', '--variant', 'shouts'])).toBe(0)
    expect(await engram(['baseline', 'save', '1', '--baselines', baselines])).toBe(0)
    expect(out.at(-1)).toMatch(
      /^greet: new in the baseline\n\nshouts: new in the baseline\n\nsaved \S+\/baselines\/greeting\.json$/
    )
    const saved = JSON.parse(await readFile(join(baselines, 'greeting.json'), 'utf8'))
    expect(Object.keys(saved.variants)).toEqual(['greet', 'shouts'])
    expect(saved.variants.greet.outcomes).toEqual({ greet: { passes: 1, trials: 1 }, shout: { passes: 0, trials: 1 } })

    expect(await engram(['ci', '1', '--baselines', baselines], true)).toBe(0)
    expect(await engram(['run', '-k', '1', '--variant', 'shouts'])).toBe(0)
    expect(await engram(['score', '2'])).toBe(0)
    expect(await engram(['ci', '2', '--baselines', baselines, '--max-cost-increase', '0.5'], true)).toBe(0)
    const results = JSON.parse(out.at(-1) ?? '{}').results as { rule: string; pass: boolean }[]
    expect(results.map((result) => [result.rule, result.pass])).toEqual([
      ['infra errors shouts', true],
      ['non-inferiority shouts', true],
      ['cost per passing trial shouts', true]
    ])

    expect(await engram(['run', '-k', '1', '--variant', 'evidence'])).toBe(0)
    expect(await engram(['score', '3'])).toBe(0)
    expect(await engram(['ci', '3', '--baselines', baselines])).toBe(1)
    expect(err.at(-1)).toBe('engram: ci failed: baseline evidence')

    expect(await engram(['baseline', 'save', '2', '--baselines', baselines])).toBe(0)
    expect(out.at(-1)).toContain('shouts against the saved baseline')
    expect(out.at(-1)).toContain('pass rate 50.0% -> 50.0%')
  })

  it('reruns the cases that failed in the latest scored run and reports them case by case', async () => {
    expect(await engram(['run', '--failed'])).toBe(1)
    expect(err.at(-1)).toBe("engram: task 'greeting' has no scored run to take failed cases from")
    expect(await engram(['run', '--variant', 'greet', '-k', '2'])).toBe(0)
    expect(await engram(['score', '1'])).toBe(0)
    expect(await engram(['run', '--variant', 'greet', '--failed', '-k', '2'])).toBe(0)
    expect(out.at(-1)).toMatch(/: 2 trials\n/)
    expect(await engram(['score', '2'])).toBe(0)
    expect(out.at(-1)).toContain('only cases that failed in run')
    expect(out.at(-1)).toContain('  shout: was 0/2, now 0/2')
    expect(out.at(-1)).not.toMatch(/pass rate \d/)
    expect(await engram(['compare', '1', '2'])).toBe(1)
    expect(err.at(-1)).toContain('only has cases that failed in run')
    expect(await engram(['ci', '2'])).toBe(1)
    expect(err.at(-1)).toContain('ci needs a run of every case')
  })

  it('imports rows and promotes failing trials into suites', async () => {
    const rows = join(runs, 'rows.jsonl')
    const suite = join(runs, 'suites', 'new.jsonl')
    await writeFile(rows, '{"name":"Cy","ref":"c1","want":{"greeting":"Hello, Cy"}}\n')
    expect(
      await engram([
        'cases',
        'import',
        rows,
        '--to',
        suite,
        '--input-field',
        'name',
        '--id-field',
        'ref',
        '--expected-field',
        'want'
      ])
    ).toBe(0)
    expect(out.at(-1)).toBe('imported 1 cases, skipped 0 with existing ids')
    expect(await engram(['run', '-k', '1', '--variant', 'greet'])).toBe(0)
    expect(await engram(['score', '1'])).toBe(0)
    expect(await engram(['cases', 'promote', '1', '--to', suite])).toBe(0)
    expect(out.at(-1)).toContain('promoted 1 failing cases')
    expect((await readFile(suite, 'utf8')).trim().split('\n')).toHaveLength(2)
    expect(await engram(['cases', 'promote', '1'])).toBe(1)
    expect(err.at(-1)).toBe('engram: choose the suite file to write with --to <suite>.jsonl')
    expect(await engram(['cases', 'list'])).toBe(1)
  })

  it('loads a TypeScript config without tsx and names the fix for an import without an extension', async () => {
    const project = join(runs, 'plain')
    await mkdir(project)
    await writeFile(join(project, 'agent.ts'), 'export const tasks: unknown[] = []\n')
    await writeFile(join(project, 'engram.config.ts'), "import { tasks } from './agent.ts'\nexport default { tasks }\n")
    await writeFile(join(project, 'bare.config.ts'), "import { tasks } from './agent'\nexport default { tasks }\n")
    const plain = {
      ...io(),
      cwd: project,
      worker: { nodeArgs: [], workerPath: join(repo, 'build', 'worker', 'main.js') }
    }
    expect(await main(['validate'], plain)).toBe(0)
    expect(await main(['validate', '--config', 'bare.config.ts'], plain)).toBe(1)
    expect(err.at(-1)).toContain('import local files with their .ts extension, or load tsx with')
  })

  it('scaffolds a template without overwriting files', async () => {
    const project = join(runs, 'project')
    await mkdir(project)
    await writeFile(join(project, 'GUIDE.md'), 'mine')
    const scaffold = { ...io(), cwd: project }
    expect(await main(['init', 'mcp-agent'], scaffold)).toBe(0)
    expect(out.at(-1)).toContain('kept 1 existing: GUIDE.md')
    expect(await readFile(join(project, 'GUIDE.md'), 'utf8')).toBe('mine')
    const manifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'))
    expect(manifest).toMatchObject({
      type: 'module',
      devDependencies: { '@2bad/engram-mcp': expect.any(String) }
    })
    expect(manifest).not.toHaveProperty('engram')
    expect(manifest.devDependencies).not.toHaveProperty('tsx')
    expect(await readFile(join(project, 'suites', 'agent.jsonl'), 'utf8')).toContain('refund')
    expect(await main(['init', 'skill-uplift'], { ...scaffold, json: true })).toBe(0)
    expect(JSON.parse(out.at(-1) ?? '{}').skipped).toContain('package.json')
    expect(await main(['init', 'nope'], scaffold)).toBe(1)
    expect(err.at(-1)).toContain(
      'choose a template: engram init <extraction|mcp-agent|mcp-selection|skill-trigger|skill-uplift>'
    )
  })

  it('exports a scored run as OTLP JSON lines or to an OTLP endpoint', async () => {
    expect(await engram(['run', '-k', '1', '--variant', 'greet'])).toBe(0)
    expect(await engram(['score'])).toBe(0)
    expect(await engram(['export'])).toBe(0)
    const requests = (out.at(-1) ?? '').split('\n').map((line) => parseOtlpJson(JSON.parse(line)))
    expect(requests).toHaveLength(2)
    const root = requests[0]?.spans.find((span) => span.parentSpanId === undefined)
    expect(root?.attributes).toMatchObject({ 'engram.variant': 'greet', 'engram.status': 'ok' })
    expect(['pass', 'fail']).toContain(root?.attributes['engram.verdict'])

    expect(await engram(['export', '--failed'])).toBe(0)
    expect((out.at(-1) ?? '').split('\n')).toHaveLength(1)

    const received: { headers: IncomingHttpHeaders; body: Buffer }[] = []
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        received.push({ headers: request.headers, body: Buffer.concat(chunks) })
        response.writeHead(request.url?.startsWith('/broken/') === true ? 500 : 200).end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    process.env['OTEL_EXPORTER_OTLP_HEADERS'] = 'authorization=Basic%20abc,x-team=evals'
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      expect(await engram(['export', '@', '--endpoint', url, '--case', 'greet'])).toBe(0)
      const [summary, line] = (out.at(-1) ?? '').split('\n')
      expect(summary).toMatch(/^exported 1 trials of run \S+ to http:\/\/127\.0\.0\.1:\d+\/v1\/traces$/)
      expect(line).toMatch(/^[0-9a-f]{32} {2}greet {2}greet#0 {2}(pass|fail)$/)
      expect(received[0]?.headers).toMatchObject({ authorization: 'Basic abc', 'x-team': 'evals' })
      const batch = decodeOtlp(received[0]?.body ?? Buffer.alloc(0), 'application/x-protobuf', 'traces')
      expect(batch.spans.find((span) => span.name === 'trial greet')?.traceId).toBe(line?.slice(0, 32))
      expect(await engram(['export', '@', '--endpoint', `${url}/broken`])).toBe(1)
      expect(err.at(-1)).toBe(`engram: ${url}/broken/v1/traces answered 500 Internal Server Error`)
    } finally {
      delete process.env['OTEL_EXPORTER_OTLP_HEADERS']
      server.close()
    }
  })

  it('prints the JSON Schemas', async () => {
    expect(await engram(['schema'])).toBe(0)
    expect(Object.keys(JSON.parse(out[0] ?? '{}'))).toContain('trial')
  })

  it('reports errors with a message and exit code 1', async () => {
    expect(await engram(['show'])).toBe(1)
    expect(err[0]).toMatch(/^engram: no runs in /)
    expect(await engram(['run', '-k', '0'])).toBe(1)
    expect(err[1]).toBe("engram: --k must be an integer of at least 1, got '0'")
    expect(await engram(['score', '7'], true)).toBe(1)
  })
})
