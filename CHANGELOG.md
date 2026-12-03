# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-03

### Breaking Changes

- `outputContains` and `outputNotContains` now take the text first and the name in options. Write `outputContains(text, { name })`.
- Runs stored by earlier versions no longer load. Rerun them.
- Removed `ENGRAM_TRACE` from command subjects. Send OpenTelemetry traces instead.
- `fromFunction` now takes the function first and an optional description second. Write `fromFunction(run, describe)`.
- `describe` now returns only `runtime`, `components`, `limits` and `extra`. Remove models, prompts and tools from it.
- `ci` now compares with the committed `baselines/<task>.json` instead of `--baseline <run>`. Run `engram baseline save` and commit the file.
- `ci` non-inferiority and cost rules now apply per variant and end with its name. Match `non-inferiority <variant>` in tools that read `--json`.
- Renamed `field` to `expect`, which takes the scorer in options. Write `expect('topic', { scorer })`.
- `expected` on the base `caseSchema` is now `unknown`. Extend `caseSchema` to give it a shape.
- `engram run` now repeats each case 3 times by default. Pass `-k 1` for one try per case.
- `judge` and `classifier` are now diagnostic by default. Set `required: true` after calibrating them.
- `engram run` now leaves out holdout cases. Pass `--split holdout` to run them.
- Removed `passWhen` from tasks. Decide verdicts with `required`, `needs` and `ensemble`.
- Removed `crossTables` from tasks. Check a judge against human labels with `engram judge calibrate`.
- `task` now takes `checks` as a function that gets the check constructors. Write `checks: ({ expect }) => [expect('topic')]`.
- Check constructors such as `expect`, `called` and `judge` are no longer exported. Take them from the `checks` function.
- Renamed subjects to variants: `subjects` is `variants`, `Subject` is `Variant`, `commandSubject` is `commandVariant`. Rename them in configs.
- Renamed `--subject` to `--variant` and `engram subject check` to `engram variant check`. Update scripts that call them.
- `compare` now takes `--variant` twice instead of `--variants <baseline>,<candidate>`. Write `--variant a --variant b`.
- Renamed `skillSubject` to `skillVariant` and `toolSelectionSubject` to `toolSelectionVariant`. `fromTraces` now returns `variant`.

### Added

- `called`, `notCalled`, `callOrder`, `policy` and the output text checks can now read expectations from the case
- `called`, `notCalled`, `outputContains` and `outputNotContains` now accept a list of tools or texts
- `calledWith` predicates now receive the case as a second argument
- Added the `version` option to tool and output text checks
- Spans now keep GenAI request parameters, system instructions and tool definitions in `attributes`
- Spans from OpenTelemetry now keep MCP attributes such as `mcp.method.name` and `mcp.session.id`
- `fromTraces` now reads GenAI message events, such as those of the official OpenAI instrumentation
- `commandSubject` now records the OpenTelemetry GenAI traces the program sends
- Added `engram export` to write runs as OpenTelemetry GenAI traces or send them to a trace viewer
- Added `engram baseline save` to store a scored run as the baseline for `ci`
- `ci` now fails when a variant has no baseline or the baseline used other checks
- Added the `--baselines` option to keep baseline files in another directory
- Added `run --failed` to rerun only the cases that failed in the latest scored run
- `engram schema` now prints the schema of baseline files
- A case `expected` can now be any JSON value, such as a plain string or a list
- `expect()` without a key compares the whole output with the whole `expected` value
- `expect` now takes `name`, `group`, `required`, `needs` and `version`
- Added the case `metadata` field for values such as source or difficulty
- `engram validate` now names cases whose `expected` is not an object when a check reads one key
- Added the `expectedKey` check field to get the same validation for custom checks
- Added `--split` to `engram run` to select cases by split
- Checks inside `task` now get the case and output types without type arguments
- `outputContains` and `outputNotContains` now accept regular expressions, such as `/refund/i` for any case
- Added the `threshold` check field to pass scores whose `value` reaches it

### Fixed

- Fixed rescoring counting cached judge and classifier verdicts as new evaluator cost
- Fixed `fromTraces` counting cost twice when two instrumentations record the same model call
- Fixed `fromTraces` missing cache write tokens in traces from Claude Code and the Anthropic SDK

### Changed

- `snapshotMatches` now names each value that differs from the expected end state
- Runs now record the models, request parameters, system prompt and tools of each variant from its calls
- Model spans now store messages in the OpenTelemetry GenAI format
- Trials with infrastructure or simulated user errors now run again, up to three attempts
- `--resume` now also reruns trials that ended in infrastructure or simulated user errors
- `cases import` now reads `id`, `expected`, `metadata` and `tags` from each row by default
- `engram run` now scores the trials and prints the report. `engram score` scores a stored run again.
- `run --max-cost` now covers scoring as well as the trials
- `engram init` no longer adds tsx. Node.js loads `engram.config.ts` without it.
- A local import without an extension now fails with a message that names the fix
- Templates now use the AI SDK's `createProviderRegistry` instead of its deprecated `experimental_createProviderRegistry`

### Removed

- Removed the unused `tool` field from trace spans. Audit records keep the source of each tool call.

## [0.1.2] - 2026-11-30

### Fixed

- Fixed missing build files in npm packages

## [0.1.1] - 2026-11-30

### Changed

- All packages are now published with npm provenance attestations

## [0.1.0] - 2026-11-29

### Breaking Changes

- Replaced the Python package with `@2bad/engram` for TypeScript and Node.js 26. Port configs to `engram.config.ts` and start new runs.

### Added

- Added the `engram` CLI with `run`, `score`, `show`, `compare`, `list` and `validate`
- Added `engram init` with five project templates, each with an eval guide
- Added `fromFunction` subjects and session subjects for TypeScript code
- Added `commandSubject` for subjects in any language over stdin and stdout
- Added `engram subject check` to run one case without storing a run
- Added the `field`, `outputContains`, `outputNotContains` and `snapshotMatches` checks
- Added the `called`, `notCalled`, `calledWith`, `callOrder` and `policy` tool checks
- Added `judge`, `classifier` and `ensemble` evaluators with cached verdicts and cost per score
- Added the `spans` and `turns` options to `judge` for per-span and per-turn scores
- Added `engram label` and `engram judge calibrate` to measure judge agreement with human labels
- Added task `setup` for simulated tools with audit records and final snapshots
- Added case `faults` and the `recovery` check for fault injection
- Added `scenario` cases for scripted and simulated multi-turn conversations
- Added `simulatedUser`, with its model and prompt stored with every run
- Added variants in one run with pass^k, confidence intervals and minimum detectable effect
- Added `compare` for two variants or runs, with an unpaired test for runs sharing no cases
- Added report lints for weak evals, such as one repeat or a same-family judge
- Added `engram ci` rules for must-pass cases, non-inferiority, cost and infrastructure errors
- Added `--junit` and `--markdown` output to `engram ci`
- Added `--max-cost` to `run` and `score` to stop at a budget in USD
- Added `--resume` to `run` to continue an interrupted run
- Added `engram cases import` and `engram cases promote` to grow suites
- Added loader suites, `{ name, load }`, next to `.jsonl` files and directories
- Added `concurrency` and `prices` to the config for per-model limits and cost
- Added `engram schema` to print the JSON Schemas of the stored files
- Added `@2bad/engram-mcp` with audited MCP tools, tool selection, record and replay
- Added the `engram-mcp-proxy` command to audit MCP servers that an agent starts itself
- Added `@2bad/engram-skills` for Agent Skill trigger and uplift evals on the Claude Agent SDK
- Added `@2bad/engram-otel` to score OpenTelemetry GenAI traces from production

### Removed

- Removed the LiteLLM model layer. Register AI SDK providers in `models` instead.
- Removed Dynamiq support
