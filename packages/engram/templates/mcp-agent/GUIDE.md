# MCP agent eval

An AI SDK agent uses the tools of `server.mjs` through `mcpTools()`. Every call is written to the trial audit log,
so checks see what the agent did, not what it says it did. `notCalled()` turns a forbidden call into a risk check.

- Agents vary between runs: keep `-k` at 3 or more and read pass^k next to pass@1.
- Record a session with `recording: { file, mode: "record" }` and replay it offline with `mode: "replay"`.

## Working with this eval

- Read failing trials before you add checks. Most problems show up in the first 20 failures you read.
- Keep two suites: a capability suite of hard cases you expect to fail, and a regression suite that must keep passing.
  Tag the cases that must never fail with `critical` and run `engram ci --must-pass tag:critical`.
- Grow the suite from real failures with `engram cases promote <run> --to suites/<suite>.jsonl`.
- Every pass rate comes with an interval. If the report says the smallest detectable change is 20 points, a 5 point
  difference is noise: add cases or repeats before you act on it.
- Before a judge decides pass or fail, label 30 or more trials with `engram label` and run `engram judge calibrate`.

## Commands

```sh
engram validate          # load the config and suites
engram variant check     # run one case and look at the output
engram run               # run every case three times and score it
engram score             # score a run again after you change checks
engram show              # the report with intervals and lints
engram compare           # compare the first two variants case by case
```
