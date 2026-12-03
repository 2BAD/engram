# CI

```sh
npx engram run -k 3 --label "$GITHUB_SHA"
npx engram score
npx engram ci @ --must-pass tag:critical --junit engram.xml --markdown engram.md
```

`ci` exits with code 1 when a rule fails.

## Rules

```text
--must-pass tag:<tag>      every case with the tag passes every repeat
--margin <f>               largest drop in pass rate below the baseline, default 0.05
--max-cost-increase <f>    cost per passing trial rises at most this fraction above the baseline
--max-infra <f>            share of infrastructure errors, default 0.05
--min-kappa <f>            calibrated required judges agree with human labels at least this well
```

`--junit` writes JUnit XML for test reporters. `--markdown` writes a summary for a pull request comment.

## Baselines

```sh
npx engram run -k 3
npx engram score
npx engram baseline save
git add baselines/tickets.json
```

`baseline save` writes the latest scored run to `baselines/<task>.json`. Commit the file.
`ci` compares each variant of a run with the same variant in the file, case by case.
The file holds case ids, input hashes, pass counts, the variant configuration and cost. It holds no inputs or outputs.

Save the baseline again in the pull request that changes results on purpose.
`baseline save` prints the comparison with the file it replaces. The diff shows which cases changed.

```text
-    "double-charge": { "passes": 1, "trials": 3 },
+    "double-charge": { "passes": 3, "trials": 3 },
```

`ci` fails when a variant is missing from the baseline. It also fails when the baseline was scored with other checks.
Save the baseline again in both cases.
`baseline save` refuses a run that is not scored, stopped early or limited to failed cases.
`--baselines <dir>` reads and writes baseline files in another directory.

## Judge calibration

```sh
npx engram label @ --check honest-reply
npx engram judge calibrate honest-reply
```

`label` shows trials one at a time in the terminal and stores your verdicts in `labels/`.
`judge calibrate` compares the judge with them and stores the agreement.
Reports lint required judges without calibration. They also lint judges whose agreement is low.
Label at least 30 trials.
