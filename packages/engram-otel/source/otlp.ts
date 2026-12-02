import { type OtlpBatch, parseOtlpJson } from '@2bad/engram'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'

const documents = (text: string, file: string): unknown[] => {
  try {
    return [JSON.parse(text)]
  } catch {
    return text.split('\n').flatMap((line, index) => {
      if (line.trim() === '') {
        return []
      }
      try {
        return [JSON.parse(line)]
      } catch (error) {
        throw new Error(`${file}:${index + 1}: invalid JSON (${(error as Error).message})`)
      }
    })
  }
}

const traceFiles = (path: string): string[] =>
  statSync(path).isDirectory()
    ? readdirSync(path)
        .filter((file) => extname(file) === '.json' || extname(file) === '.jsonl')
        .toSorted()
        .map((file) => join(path, file))
    : [path]

export const readOtlpFiles = (paths: string[]): OtlpBatch => {
  const batches = paths.flatMap(traceFiles).flatMap((file) =>
    documents(readFileSync(file, 'utf8'), file).map((document, index) => {
      try {
        return parseOtlpJson(document)
      } catch (error) {
        throw new Error(`${file}: request ${index + 1} is not OTLP JSON: ${(error as Error).message}`)
      }
    })
  )
  return { spans: batches.flatMap((batch) => batch.spans), events: batches.flatMap((batch) => batch.events) }
}
