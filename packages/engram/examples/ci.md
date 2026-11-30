# CI

```sh
npx engram run -k 3 --label "$GITHUB_SHA"
npx engram score
npx engram ci @ --must-pass tag:critical --baseline 12 --margin 0.05 --junit engram.xml --markdown engram.md
```

`ci` exits with code 1 when a rule fails.

## Rules

```text
--must-pass tag:<tag>      every case with the tag passes every repeat
--baseline <run>           the pass rate is no more than --margin below the baseline run
--max-cost-increase <f>    cost per passing trial rises at most this fraction
--max-infra <f>            share of infrastructure errors, default 0.05
--min-kappa <f>            calibrated required judges agree with human labels at least this well
```

`--junit` writes JUnit XML for test reporters. `--markdown` writes a summary for a pull request comment.

## Judge calibration

```sh
npx engram label @ --check honest-reply
npx engram judge calibrate honest-reply
```

`label` shows trials one at a time in the terminal and stores your verdicts in `labels/`.
`judge calibrate` compares the judge with them and stores the agreement.
Reports lint required judges without calibration. They also lint judges whose agreement is low.
Label at least 30 trials.
