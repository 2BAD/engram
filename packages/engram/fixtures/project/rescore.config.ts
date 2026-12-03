import config from './engram.config.ts'
import { task } from '../../source/index.ts'

const [greeting] = config.tasks

export default {
  tasks: [
    task({
      ...greeting!,
      checks: ({ expect }) => [
        expect('greeting', {
          scorer: (actual, wanted) => String(actual).toLowerCase() === String(wanted).toLowerCase()
        })
      ]
    })
  ]
}
