import { Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { loadConfig } from '~/config.ts'
import type { Acquire } from '~/limiter.ts'
import { createHost } from '~/worker/host.ts'
import type { Event, Grant, Request, Response } from '~/worker/protocol.ts'

const channel = new Socket({ fd: 3, readable: true, writable: true })
const send = (message: Response | Event): void => {
  channel.write(`${JSON.stringify(message)}\n`)
}

const granted = new Map<number, () => void>()
let nextSlot = 1
const acquire: Acquire = async (model, limit) => {
  const slot = nextSlot++
  await new Promise<void>((resolve) => {
    granted.set(slot, resolve)
    send({ type: 'acquire', slot, model, limit })
  })
  return () => send({ type: 'release', slot })
}

const start = async (configPath: string | undefined): Promise<void> => {
  if (configPath === undefined) {
    throw new Error('missing config path')
  }
  const handle = createHost(await loadConfig(configPath), configPath, send, acquire)
  createInterface({ input: channel }).on('line', (line) => {
    const message = JSON.parse(line) as Request | Grant
    if (message.type === 'granted') {
      granted.get(message.slot)?.()
      granted.delete(message.slot)
      return
    }
    void handle(message)
  })
  send({ type: 'ready' })
}

try {
  await start(process.argv[2])
} catch (error) {
  send({ type: 'fatal', message: (error as Error).message })
  process.exitCode = 1
  channel.end()
}
