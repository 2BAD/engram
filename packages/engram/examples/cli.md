# CLI

```sh
npx engram validate
npx engram run
npx engram compare @ --variant baseline --variant candidate
```

Commands read `engram.config.ts` from the current directory. `--config` names another file.
Runs are stored in `runs/`. `--runs` names another directory.
`--json` prints JSON. Output is JSON when stdout is not a terminal.

## TypeScript configs

Node.js loads `engram.config.ts` without a build step. Import local files with their `.ts` extension.
Type-checking such imports needs `allowImportingTsExtensions` in `tsconfig.json`.

```json
{
  "engram": { "nodeArgs": ["--import", "tsx"] }
}
```

Imports without an extension and path aliases need tsx. Workers start with `nodeArgs` from `package.json`.
`--node-args="--import tsx"` sets them for one command.

## `run`

```sh
npx engram run --task tickets --variant baseline --variant candidate -k 5 --tag critical --label "prompt v2"
```

`-k` repeats each case, 3 times by default. Keep it at 3 or more for agents.
`--case`, `--tag`, `--split` and `--limit` select cases. `--label` names the run in reports.
Holdout cases run only with `--split holdout`.
`run` scores the trials when they finish and prints the report.
`--max-cost` stops starting trials and scores once the run costs the amount in USD.
`--resume <run>` completes a run. It runs missing trials and reruns trials with infrastructure or simulated user errors.
A trial with an infrastructure or simulated user error runs again, up to three attempts. `retries` in the report counts these reruns.
`--concurrency` sets the number of worker processes. `concurrency` in the config limits calls per model.

## Failed cases

```sh
npx engram run --failed
```

```text
baseline
  shout: was 0/3, now 2/3
```

`--failed` runs only the cases that failed in the task's latest scored run.
The report lists each case with its earlier and new result. It shows no pass rate.
Cases picked because they failed pass more often on a rerun by chance.
`compare`, `ci` and `baseline save` refuse such a run. Run every case before you decide.

## `score` and `show`

```sh
npx engram score @
npx engram show 3 --must-pass tag:critical
```

`score` runs the current checks again over a stored run. It never runs the variants again.
`--max-cost` stops scoring once evaluator cost reaches the amount. The report says how many trials it left out.
`show` prints a scored run. Runs are named by `#N`, `N`, `@` for the latest, or the run id.

## `compare`

```sh
npx engram compare 4 7
npx engram compare 7 --variant baseline --variant candidate
npx engram compare 7 --score-sets 1a2b3c4d5e6f,6f5e4d3c2b1a
```

Two runs or two variants are compared case by case with a paired test.
`--variant` names the baseline variant, then the candidate. One `--variant` picks the same variant in both runs.
Runs that share no cases, such as two windows of production traces, get an unpaired test and a lint.
The output lists fixed and broken cases, configuration changes and the cost per passing trial.
`--score-sets` compares two scorings of one run verdict by verdict.

## `export`

```sh
npx engram export @ --failed --endpoint http://localhost:4318
```

```text
exported 1 trials of run 20261202-081741702-b11e to http://localhost:4318/v1/traces
38c46c13c6f11b8af806e4b94a1cc2df  promoted-broken-order  baseline#0  fail
```

Each trial becomes one trace, listed with its trace id. Open the id in Jaeger, Phoenix or Langfuse.
A failed trial is marked as an error with each failing check and its reason.
The trace holds the conversation, every model and tool call, and the scores as events named after their checks.
`--failed`, `--case` and `--variant` select trials. Without `--endpoint`, `export` prints OTLP JSON, one trace per line.
For a viewer that needs a key, set `OTEL_EXPORTER_OTLP_HEADERS`, for example `Authorization=Basic%20<key>`.

## Lints

Reports end with lints about the eval itself.

```text
lints
  single-repeat-agent: k = 1 on an agent run: one try per case measures luck as much as quality, use -k 3 or more
  same-family-judge: judge honest-reply uses anthropic:claude-sonnet-5-5, the same model family as a variant
  saturated-suite: every case passed every repeat in every variant: the suite cannot show improvements
```

## Other commands

```text
engram init <template>     extraction, mcp-selection, mcp-agent, skill-trigger or skill-uplift
engram export              a run as OpenTelemetry traces
engram list                stored runs with their short ids
engram baseline save       the latest scored run as the baseline for ci (see CI)
engram variant check       one case through one variant, nothing stored
engram schema              JSON Schemas of the stored files
```
