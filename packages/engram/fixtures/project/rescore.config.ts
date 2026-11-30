import config from './engram.config.ts'
import { field, task } from '../../source/index.ts'

const [greeting] = config.tasks

export default {
  tasks: [
    task({
      ...greeting!,
      checks: [
        field('greeting', (predicted, expected) => String(predicted).toLowerCase() === String(expected).toLowerCase())
      ]
    })
  ]
}
