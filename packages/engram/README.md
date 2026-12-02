# @2bad/engram

Eval runner for LLM calls, MCP servers, Agent Skills and agents.

- Checks over the output, tool calls, audit records and end state of every trial
- Repeats with pass^k, confidence intervals and paired comparison of variants
- The configuration of each variant stored with every run
- Subjects in any language over stdin and stdout
- Runs stored as files, no server

## Install

```sh
npm install --save-dev @2bad/engram ai zod tsx
```

Node.js 26 or later. ESM only.

## Quick start

`npx engram init extraction` writes this project, a suite and a guide.

```ts
// engram.config.ts
import { anthropic } from '@ai-sdk/anthropic'
import { caseSchema, field, fromFunction, task } from '@2bad/engram'
import { experimental_createProviderRegistry, generateText, Output } from 'ai'
import { z } from 'zod'

const model = 'anthropic:claude-haiku-5-5'
const ticket = z.object({ topic: z.enum(['billing', 'shipping', 'other']) })

const classify = fromFunction<{ text: string }, z.infer<typeof ticket>>(
  () => ({
    runtime: { name: 'ai-sdk' },
    models: [{ role: 'classifier', id: model }],
    prompts: {},
    tools: [],
    components: [],
    limits: {}
  }),
  async (ctx) => {
    const result = await generateText({
      model: ctx.model(model),
      prompt: ctx.input.text,
      output: Output.object({ schema: ticket })
    })
    return result.output
  }
)

export default {
  models: experimental_createProviderRegistry({ anthropic }),
  tasks: [
    task({
      name: 'tickets',
      case: caseSchema.extend({ input: z.object({ text: z.string() }) }),
      output: ticket,
      suites: ['suites/tickets.jsonl'],
      subjects: { baseline: classify },
      checks: [field('topic')]
    })
  ]
}
```

The suite goes in `suites/tickets.jsonl`.

```jsonl
{"id":"double-charge","input":{"text":"I was charged twice this month."},"expected":{"topic":"billing"}}
{"id":"late-parcel","input":{"text":"My parcel is a week late."},"expected":{"topic":"shipping"}}
```

Add `"engram": { "nodeArgs": ["--import", "tsx"] }` to `package.json`. Then run and score.

```sh
npx engram run -k 3
npx engram score
```

```text
baseline
  pass rate 100.0% [34.2%, 100.0%] (wilson, 2 cases)  smallest detectable change 132.0 pp
  pass^3 100.0%  pass@1 100.0%  gap 0.0 pp  consistency 100.0%  flaky 0 cases
  completion 100.0% (done 6)
  topic: 100.0%  (pass 6, fail 0, error 0, skipped 0)
lints
  saturated-suite: every case passed every repeat in every variant: the suite cannot show improvements, add harder cases
```

## Examples

- [Subjects](examples/subjects.md): functions, sessions and programs in any language
- [Checks](examples/checks.md): field, tool, end state, judge and classifier checks
- [Suites](examples/suites.md): case files, loaders, importing and promoting cases
- [Environments](examples/environments.md): simulated tools, end state and injected faults
- [Conversations](examples/conversations.md): scripted and simulated users, per-turn scores
- [CLI](examples/cli.md): running, scoring, comparing and resuming
- [CI](examples/ci.md): rules, baselines and judge calibration

## API

```ts
task(definition: Task): Task
fromFunction(describe: () => SystemConfig, run: (ctx: TrialContext) => Promise<Output>): Subject
commandSubject(options: { cmd: string[]; cwd?: string; env?: Record<string, string>; describe?: () => SystemConfig }): Subject
simulatedUser(options: { model: string; prompt?: string }): SimulatedUser
createWorkspace(files: Record<string, string>): Promise<Workspace>

field(name: string, scorer?: Scorer): Check
outputContains(text: string | string[] | ((testCase) => string | string[] | undefined), options?): Check
outputNotContains(text: string | string[] | ((testCase) => string | string[] | undefined), options?): Check
snapshotMatches(name: string, predicate?: (value, testCase) => boolean): Check
called(tools: string | string[] | ((testCase) => string | string[] | undefined), options?): Check
notCalled(tools: string | string[] | ((testCase) => string | string[] | undefined), options?): Check
calledWith(tool: string, predicate: (args, testCase) => boolean, options?): Check
callOrder(tools: string[] | ((testCase) => string[] | undefined), options?): Check
policy(rules: Policy | ((testCase) => Policy | undefined), options?): Check
recovery(options?): Check
judge(options: JudgeOptions): Check
classifier(options: ClassifierOptions): Check
ensemble(options: { name: string; rule: 'majority' | 'all' | 'any' }, checks: Check[]): Check

caseSchema, trialSchema, scoreSchema, systemConfigSchema, jsonSchemas()
```

Tool and output text checks, `judge`, `classifier` and `ensemble` also take `group`, `required`, `needs` and `version`.
A check given a function reads its expectation from the case. A case where the function returns `undefined` is skipped.
Tool checks read audit records when a trial has them and the trace otherwise.

## License

MIT
