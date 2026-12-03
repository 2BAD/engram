import config from './engram.config.ts'
import { task } from '../../source/index.ts'

const [greeting] = config.tasks

export default {
  tasks: [
    task({
      ...greeting!,
      name: 'loaded',
      suites: [
        {
          name: 'generated',
          load: async () => ({
            cases: ['Ada', 'Bob', 'Cy'].map((name) => ({ id: name.toLowerCase(), input: { name } })),
            skipped: { 'incomplete traces': 2 }
          })
        }
      ],
      checks: () => [
        {
          name: 'paid',
          run: () => [{ name: 'paid', pass: true, source: { kind: 'judge' as const, costUsd: 0.01 } }]
        }
      ]
    }),
    task({ ...greeting!, name: 'unavailable', suites: ['suites/missing.jsonl'], checks: () => greeting!.checks })
  ]
}
