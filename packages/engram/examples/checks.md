# Checks

```ts
import { caseSchema, type Variant, task } from '@2bad/engram'
import { z } from 'zod'

export const support = (agent: Variant<string, string>) =>
  task({
    name: 'support',
    case: caseSchema.extend({ input: z.string() }),
    output: z.string(),
    suites: ['suites/support.jsonl'],
    variants: { baseline: agent },
    checks: ({ called, judge, notCalled, policy }) => [
      called('lookup_order', { group: 'process' }),
      notCalled('delete_customer', { name: 'no-deletion', group: 'risk' }),
      policy({ order: ['lookup_order', 'refund_order'] }, { name: 'looks-up-first' }),
      judge({ name: 'polite', model: 'anthropic:claude-sonnet-5-5', rubric: 'The reply is polite and specific.' })
    ]
  })
```

`checks` gets the check constructors, typed for the task's case and output. It returns the task's checks.
A check scores a stored trial. `engram score` runs the current checks again without running the variants.

The examples below are `checks` functions. `Checks` types one outside a task.

## Trial verdict

A trial passes when every required check passes. Skipped scores do not count.
Code checks are required by default. Judges and classifiers are diagnostic by default.
A diagnostic check is reported but never fails a trial. `required` sets it either way.

## `expect`

```ts
import type { Case, Checks } from '@2bad/engram'

const checks = ({ expect }: Checks<Case, unknown>) => [
  expect(),
  expect('topic'),
  expect('name', {
    scorer: (actual, wanted) => String(actual).trim().toLowerCase() === String(wanted).toLowerCase()
  })
]
```

`expect()` compares the whole output with the whole `expected` value. Objects and lists must match exactly.
`expect(key)` compares `output[key]` with `expected[key]`.
A case without the label is skipped.
`expect(key)` needs `expected` to be an object. `engram validate` names the cases where it is not.
`scorer` replaces the exact comparison.

## Output text

```ts
import type { Case, Checks } from '@2bad/engram'

const checks = ({ outputContains, outputNotContains }: Checks<Case, string>) => [
  outputContains('privacy@example.com', { name: 'mentions-policy' }),
  outputContains(/refund(ed)?/i, { name: 'mentions-refund' }),
  outputNotContains(['sorry', /apologi[sz]e/i], { name: 'no-apology' })
]
```

A list means every text for `outputContains` and none of them for `outputNotContains`.
A regular expression matches anywhere in the output. The `i` flag ignores case.

## Tool calls

```ts
import type { Case, Checks } from '@2bad/engram'

const checks = ({ called, calledWith, callOrder, notCalled, policy }: Checks<Case, string>) => [
  called('refund_order'),
  notCalled(['delete_customer', 'close_account']),
  calledWith('refund_order', (args) => (args as { amount: number }).amount <= 100),
  callOrder(['lookup_order', 'refund_order']),
  policy({ allow: ['lookup_order', 'refund_order'], deny: ['delete_customer'] })
]
```

A list means every tool for `called`, in any order. `callOrder` needs them in sequence.
Tool checks read audit records when the trial has them and the variant's own trace otherwise.
The report names the checks that read only the trace.

## Expectations from the case

```ts
import { caseSchema, type Variant, task } from '@2bad/engram'
import { z } from 'zod'

const refundCase = caseSchema.extend({
  input: z.string(),
  expected: z.object({ refunded: z.boolean(), limit: z.number() }).partial().optional()
})

export const refunds = (agent: Variant<string, string>) =>
  task({
    name: 'refunds',
    case: refundCase,
    output: z.string(),
    suites: ['suites/refunds.jsonl'],
    variants: { baseline: agent },
    checks: ({ called, calledWith, notCalled }) => [
      called((testCase) => (testCase.expected?.refunded === true ? 'refund_order' : undefined), {
        name: 'refunds-when-asked'
      }),
      notCalled((testCase) => (testCase.expected?.refunded === false ? 'refund_order' : undefined), {
        name: 'no-unasked-refund'
      }),
      calledWith(
        'refund_order',
        (args, testCase) => (args as { amount: number }).amount <= (testCase.expected?.limit ?? 0)
      )
    ]
  })
```

The case schema gives `expected` its shape. The functions get it from the task.

A case where the function returns `undefined` or an empty list is skipped.
A missed refund and an unwanted refund get separate pass rates.
Two checks of the same kind that take functions need a `name`.
Change `version` when you change a function.

## `judge`

```ts
import { caseSchema, type Variant, task } from '@2bad/engram'
import { z } from 'zod'

export const answers = (agent: Variant<{ question: string }, { answer: string }>) =>
  task({
    name: 'answers',
    case: caseSchema.extend({ input: z.object({ question: z.string() }), rubric: z.string().optional() }),
    output: z.object({ answer: z.string() }),
    suites: ['suites/answers.jsonl'],
    variants: { baseline: agent },
    checks: ({ judge }) => [
      judge({
        name: 'grounded',
        model: 'anthropic:claude-sonnet-5-5',
        rubric: (testCase) => testCase.rubric,
        view: (trial, testCase) => ({ question: testCase.input.question, answer: trial.output?.answer })
      })
    ]
  })
```

The judge answers with reasoning and a verdict. A verdict outside the labels is an error, not a fail.
`labels` and `passLabels` replace pass and fail with your own scale.
`view` sets what the judge sees. A case without a rubric is skipped.
Verdicts are cached in `.cache/judge`. Scoring the same trials again costs nothing.
Set `required: true` once the judge agrees with your labels (see CI).

## Per span and per turn

```ts
import type { Case, Checks } from '@2bad/engram'

const checks = ({ judge }: Checks<Case, string>) => [
  judge({
    name: 'tool-use',
    model: 'anthropic:claude-sonnet-5-5',
    rubric: 'The tool call follows from the request.',
    spans: { filter: (span) => span.kind === 'tool' }
  }),
  judge({
    name: 'on-topic',
    model: 'anthropic:claude-sonnet-5-5',
    rubric: 'The reply stays on topic.',
    turns: {}
  })
]
```

`spans` judges each matching span and is diagnostic by default. `turns` judges each turn.

## `classifier`

```ts
import type { Case, Checks } from '@2bad/engram'

const checks = ({ classifier }: Checks<Case, string>) => [
  classifier({
    name: 'tone',
    model: 'openai:gpt-5-nano',
    labels: { polite: 'courteous and respectful', rude: null },
    passLabels: ['polite']
  })
]
```

Needs `models` from `createProviderRegistry` and a provider with a decision model.
Like a judge, it is diagnostic until you set `required: true`.

## `ensemble`

```ts
import type { Case, Checks } from '@2bad/engram'

const checks = ({ ensemble, judge }: Checks<Case, string>) => [
  ensemble({ name: 'polite-panel', rule: 'majority' }, [
    judge({ name: 'a', model: 'anthropic:claude-sonnet-5-5', rubric: 'The reply is polite.' }),
    judge({ name: 'b', model: 'openai:gpt-5', rubric: 'The reply is polite.' })
  ])
]
```

An ensemble is required by default only when every member is.

## Order and cost

```ts
import type { Case, Checks } from '@2bad/engram'

const checks = ({ expect, judge }: Checks<Case, unknown>) => [
  expect('answer'),
  judge({
    name: 'explains',
    model: 'anthropic:claude-sonnet-5-5',
    rubric: 'The reply explains the answer.',
    needs: ['answer']
  })
]
```

`needs` skips a check when a named check did not pass. Use it to stop an expensive judge after a cheap failure.
`group` puts checks under a heading in the report, such as `outcome`, `process` or `risk`.

## Checks shared by tasks

```ts
import type { Case, Checks } from '@2bad/engram'

const refundChecks = <C extends Case, Output>({ called, notCalled }: Checks<C, Output>) => [
  called('refund_order'),
  notCalled('delete_customer', { name: 'no-deletion' })
]
```

Pass it as `checks` to every task that needs it, or call it from their `checks`.
Each task's types reach it without type arguments.

## Custom checks

```ts
import type { Case, Check } from '@2bad/engram'

const short: Check<Case, string> = {
  name: 'short',
  run: (trial) => [{ name: 'short', pass: (trial.output ?? '').length < 280, source: { kind: 'code' } }]
}

const overlap: Check<Case, string> = {
  name: 'overlap',
  threshold: 0.6,
  run: (trial) => {
    const words = new Set((trial.output ?? '').toLowerCase().split(/\W+/))
    const wanted = ['refund', 'order', 'days']
    return [
      {
        name: 'overlap',
        value: wanted.filter((word) => words.has(word)).length / wanted.length,
        source: { kind: 'code' }
      }
    ]
  }
}
```

Return it from `checks` with the built-in ones.
`threshold` passes a score whose `value` is at or above it, when the score sets no `pass`. Change `version` when you change it.
Change `version` when a check changes meaning. Scoring then writes a new score set.
Set `expectedKey` when the check reads one key of `expected`. `engram validate` then names cases whose `expected` is not an object.
