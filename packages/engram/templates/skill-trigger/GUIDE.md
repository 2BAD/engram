# Skill trigger eval

Runs the Claude Agent SDK with the skills in `skills/` and stops at the first decision: load a skill or answer
directly. A third or more of the prompts should be ones where the skill must stay out.

- Add the other skills your users have as distractors. A skill that triggers alone may lose to a neighbour.
- Needs an Anthropic API key in the environment.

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
engram subject check     # run one case and look at the output
engram run               # run every case three times and score it
engram score             # score a run again after you change checks
engram show              # the report with intervals and lints
engram compare           # compare the first two variants case by case
```
