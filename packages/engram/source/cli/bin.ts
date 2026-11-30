#!/usr/bin/env node
import { createInterface } from 'node:readline/promises'
import { main } from '~/cli/main.ts'

const prompt = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : undefined

process.exitCode = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  json: !process.stdout.isTTY,
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  ...(prompt === undefined ? {} : { ask: (question: string) => prompt.question(question) })
})
prompt?.close()
