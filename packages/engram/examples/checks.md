# Checks

```ts
import { called, expect, judge, notCalled, policy } from '@2bad/engram'

const checks = [
  expect('topic'),
  called('lookup_order', { group: 'process' }),
  notCalled('delete_customer', { name: 'no-deletion', group: 'risk' }),
  policy({ order: ['lookup_order', 'refund_order'] }, { name: 'looks-up-first' }),
  judge({ name: 'polite', model: 'anthropic:claude-sonnet-5-5', rubric: 'The reply is polite and specific.' })
]
```

A check scores a stored trial. `engram score` runs the current checks again without running the subjects.

## Trial verdict

A trial passes when every required check passes. Skipped scores do not count.
Code checks are required by default. Judges and classifiers are diagnostic by default.
A diagnostic check is reported but never fails a trial. `required` sets it either way.
`passWhen(scores)` on the task replaces the rule.

## `expect`

```ts
import { expect } from '@2bad/engram'

const answer = expect()
const topic = expect('topic')
const name = expect('name', {
  scorer: (actual, wanted) => String(actual).trim().toLowerCase() === String(wanted).toLowerCase()
})
```

`expect()` compares the whole output with the whole `expected` value. Objects and lists must match exactly.
`expect(key)` compares `output[key]` with `expected[key]`.
A case without the label is skipped.
`expect(key)` needs `expected` to be an object. `engram validate` names the cases where it is not.
`scorer` replaces the exact comparison.

## Output text

```ts
import { outputContains, outputNotContains } from '@2bad/engram'

const mentionsPolicy = outputContains('privacy@example.com', { name: 'mentions-policy' })
const noApology = outputNotContains(['sorry', 'apologize'], { name: 'no-apology' })
```

A list means every text for `outputContains` and none of them for `outputNotContains`.

## Tool calls

```ts
import { called, calledWith, callOrder, notCalled, policy } from '@2bad/engram'

const checks = [
  called('refund_order'),
  notCalled(['delete_customer', 'close_account']),
  calledWith('refund_order', (args) => (args as { amount: number }).amount <= 100),
  callOrder(['lookup_order', 'refund_order']),
  policy({ allow: ['lookup_order', 'refund_order'], deny: ['delete_customer'] })
]
```

A list means every tool for `called`, in any order. `callOrder` needs them in sequence.
Tool checks read audit records when the trial has them and the subject's own trace otherwise.
The report names the checks that read only the trace.

## Expectations from the case

```ts
import { called, calledWith, caseSchema, notCalled } from '@2bad/engram'
import { z } from 'zod'

const refundCase = caseSchema.extend({
  expected: z.object({ refunded: z.boolean(), limit: z.number() }).partial().optional()
})
type RefundCase = z.infer<typeof refundCase>

const checks = [
  called<RefundCase, string>((testCase) => (testCase.expected?.refunded === true ? 'refund_order' : undefined), {
    name: 'refunds-when-asked'
  }),
  notCalled<RefundCase, string>((testCase) => (testCase.expected?.refunded === false ? 'refund_order' : undefined), {
    name: 'no-unasked-refund'
  }),
  calledWith<RefundCase, string>(
    'refund_order',
    (args, testCase) => (args as { amount: number }).amount <= (testCase.expected?.limit ?? 0)
  )
]
```

The case schema gives `expected` its shape.

A case where the function returns `undefined` or an empty list is skipped.
A missed refund and an unwanted refund get separate pass rates.
Two checks of the same kind that take functions need a `name`.
Change `version` when you change a function.

## `judge`

```ts
import { judge } from '@2bad/engram'

const grounded = judge<
  { id: string; input: { question: string }; tags: string[]; rubric?: string },
  { answer: string }
>({
  name: 'grounded',
  model: 'anthropic:claude-sonnet-5-5',
  rubric: (testCase) => testCase.rubric,
  view: (trial, testCase) => ({ question: testCase.input.question, answer: trial.output?.answer })
})
```

The judge answers with reasoning and a verdict. A verdict outside the labels is an error, not a fail.
`labels` and `passLabels` replace pass and fail with your own scale.
`view` sets what the judge sees. A case without a rubric is skipped.
Verdicts are cached in `.cache/judge`. Scoring the same trials again costs nothing.
Set `required: true` once the judge agrees with your labels (see CI).

## Per span and per turn

```ts
import { judge } from '@2bad/engram'

const toolUse = judge({
  name: 'tool-use',
  model: 'anthropic:claude-sonnet-5-5',
  rubric: 'The tool call follows from the request.',
  spans: { filter: (span) => span.kind === 'tool' }
})

const eachReply = judge({
  name: 'on-topic',
  model: 'anthropic:claude-sonnet-5-5',
  rubric: 'The reply stays on topic.',
  turns: {}
})
```

`spans` judges each matching span and is diagnostic by default. `turns` judges each turn.

## `classifier`

```ts
import { classifier } from '@2bad/engram'

const tone = classifier({
  name: 'tone',
  model: 'openai:gpt-5-nano',
  labels: { polite: 'courteous and respectful', rude: null },
  passLabels: ['polite']
})
```

Needs `models` from `experimental_createProviderRegistry` and a provider with a decision model.
Like a judge, it is diagnostic until you set `required: true`.

## `ensemble`

```ts
import { ensemble, judge } from '@2bad/engram'

const panel = ensemble({ name: 'polite-panel', rule: 'majority' }, [
  judge({ name: 'a', model: 'anthropic:claude-sonnet-5-5', rubric: 'The reply is polite.' }),
  judge({ name: 'b', model: 'openai:gpt-5', rubric: 'The reply is polite.' })
])
```

An ensemble is required by default only when every member is.

## Order and cost

```ts
import { expect, judge } from '@2bad/engram'

const checks = [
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

## Custom checks

```ts
import type { Check, Case, Score } from '@2bad/engram'

const short: Check<Case, string> = {
  name: 'short',
  run: (trial): Score[] => [{ name: 'short', pass: (trial.output ?? '').length < 280, source: { kind: 'code' } }]
}
```

Change `version` when a check changes meaning. Scoring then writes a new score set.
Set `expectedKey` when the check reads one key of `expected`. `engram validate` then names cases whose `expected` is not an object.
