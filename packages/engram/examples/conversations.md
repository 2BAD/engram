# Conversations

```jsonl
{"id":"scripted-refund","input":"Hi, I need a refund.","scenario":{"script":["It's order A-1.","Yes, go ahead."],"maxTurns":4}}
{"id":"one-of-two","input":"I ordered something by mistake.","scenario":{"instructions":"You are Sam. You want order G-2 refunded and G-1 kept. Give an order id only when asked.","maxTurns":6}}
```

`input` is the first user message. `scenario` makes the case a conversation. The subject never sees it.
The subject has to be a session (see Subjects).

## Turns

After each reply engram sends the next message from `script`.
When the script runs out and `instructions` is set, the simulated user writes the next message.

A conversation ends in these cases.

- the subject returns `done: true` or calls `ctx.stop`
- the script runs out and there are no instructions
- the simulated user decides the goal is met or cannot be met
- `maxTurns` is reached. The trial reports `max_turns` and does not count as completed

## Simulated user

```ts
import { caseSchema, simulatedUser, type Subject, task } from '@2bad/engram'
import { z } from 'zod'

export const conversations = (chat: Subject<string, string>) =>
  task({
    name: 'conversations',
    case: caseSchema.extend({ input: z.string() }),
    output: z.string(),
    suites: ['suites/conversations.jsonl'],
    subjects: { baseline: chat },
    user: simulatedUser({ model: 'openai:gpt-5-mini' }),
    checks: () => []
  })
```

The simulated user belongs to the task. Every variant talks to the same user.
Its model and prompt are stored with the run. `compare` lists a change to them.
Its cost is reported apart from the subject's.

The default prompt plays one short message at a time and reveals facts only when asked.
`prompt` replaces it. `defaultUserPrompt` holds the default text.

A simulated user from the same model family as the subject gets a lint.

## Simulator errors

A trial whose simulated user fails to answer is a `sim_error`. It is left out of the pass rate and listed by case.
Above 5% of trials the variant is marked invalid.

## Per-turn scores

```ts
import type { Case, Checks } from '@2bad/engram'

const checks = ({ judge }: Checks<Case, string>) => [
  judge({
    name: 'asks-before-acting',
    model: 'anthropic:claude-sonnet-5-5',
    rubric: 'The reply asks for missing information instead of guessing it.',
    turns: {}
  })
]
```

The trial verdict counts every turn score.
