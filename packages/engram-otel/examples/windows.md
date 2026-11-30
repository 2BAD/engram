# Windows

```sh
npx engram run --task production --label "week 48"
npx engram score --max-cost 5
npx engram compare 11 12
```

Run a scheduled job over the traces of each window, for example a week.

## Comparing windows

Two windows share no cases. `compare` then uses an unpaired test and adds the `unpaired-compare` lint.
A change in what users asked can explain a difference as well as a change in quality.
Configuration changes between the windows, such as a new model or prompt, are listed.

## Cost

`sample` keeps a stable share of traces: a trace kept in one import is kept in every import that contains it.
`score --max-cost` stops scoring once judge cost reaches the amount. The report shows how many trials it left out.

## Failures

```sh
npx engram cases promote @ --to suites/promoted.jsonl
```

Promoted conversations keep their later user messages as a script.
Add the fixtures and labels your eval task needs, then run them with the other cases.
