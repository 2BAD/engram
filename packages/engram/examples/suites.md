# Suites

```jsonl
{"id":"double-charge","input":{"text":"I was charged twice."},"expected":{"topic":"billing"},"tags":["critical"]}
{"id":"late-parcel","input":{"text":"My parcel is late."},"expected":{"topic":"shipping"},"split":"test"}
{"id":"vague","input":{"text":"Help."}}
```

A suite is a `.jsonl` file or a directory of `.json` files, one case each. In a directory, the file name is the case id unless the file sets one.

## Case fields

```text
id            unique within the task
input         what the subject receives
expected      any JSON value, or an object of labels read by checks such as expect and snapshotMatches
rubric        text that a judge rubric can read
fixtures      data the subject and the environment setup receive
faults        tool faults to inject (see Environments)
scenario      makes the case a conversation (see Conversations)
metadata      an object of any values, such as source or difficulty
tags          for --tag selection and --must-pass rules
split         dev, test or holdout, holdout runs only with --split holdout
labelSource   human, judge, classifier or import
origin        written, imported or promoted
```

Labels are optional. A check whose label is missing skips the case.
Subjects never see `expected`, `rubric` or `metadata`.

## Case schema

```ts
import { caseSchema } from '@2bad/engram'
import { z } from 'zod'

const ticketCase = caseSchema.extend({
  input: z.object({ text: z.string() }),
  expected: z
    .object({ topic: z.enum(['billing', 'shipping', 'other']) })
    .partial()
    .optional()
})
```

`engram validate` checks every suite against it and lists each invalid line.

## Versions

Each case has an input hash and a label hash. Fixing a label keeps the case paired with earlier runs.
Changing the input makes it a new case for `compare`.

## Loaders

```ts
import type { SuiteSource } from '@2bad/engram'

const generated: SuiteSource = {
  name: 'generated',
  load: async () => ({ cases: ['Ada', 'Bob'].map((name) => ({ id: name.toLowerCase(), input: { name } })) })
}

const suites = [generated, 'suites/written.jsonl']
```

A loader can also return `skipped` with counts by reason. `run` prints them.
Every run keeps a copy of its cases. Scoring uses the suite when the case is still there with the same input.
Otherwise it uses the copy.

## Importing rows

```sh
npx engram cases import tickets.jsonl --to suites/tickets.jsonl
```

```text
imported 120 cases, skipped 3 with existing ids
```

Rows are read the way Braintrust datasets are written: `id`, `input`, `expected`, `metadata` and `tags`.
A row without `id` gets an id from its input.
`--input-field`, `--id-field` and `--expected-field` read other fields, with dots for nested ones.
For an Inspect dataset, use `--expected-field target`.

## Promoting failures

```sh
npx engram cases promote @ --to suites/promoted.jsonl
```

Failing trials become cases tagged `promoted`. A conversation keeps its later user messages as a script.
Promoted cases have no labels or fixtures. `engram validate` names the fields a task still needs.
