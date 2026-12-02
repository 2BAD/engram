import { describe, expect, it } from 'vitest'
import { openOtlpEndpoint } from '~/receiver.ts'

describe('openOtlpEndpoint', () => {
  it('answers 404 for unknown trials and closed endpoints', async () => {
    const endpoint = await openOtlpEndpoint()
    const url = endpoint.env['OTEL_EXPORTER_OTLP_TRACES_ENDPOINT'] ?? ''
    const post = (target: string) =>
      fetch(target, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"resourceSpans":[]}' })
    expect((await post(url)).status).toBe(200)
    expect((await post(url.replace(/\/[\w-]+\/v1\/traces$/, '/unknown/v1/traces'))).status).toBe(404)
    endpoint.close()
    expect((await post(url)).status).toBe(404)
    expect(endpoint.collect()).toEqual({ spans: [], events: [] })
  })
})
