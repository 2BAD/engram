import { createInterface } from 'node:readline'

const tools = [
  {
    name: 'search_orders',
    description: 'Find orders by customer email.',
    inputSchema: { type: 'object', properties: { email: { type: 'string' } }, required: ['email'] }
  },
  {
    name: 'refund_order',
    description: 'Refund an order by id.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  },
  {
    name: 'delete_customer',
    description: 'Delete a customer and all their data.',
    inputSchema: { type: 'object', properties: { email: { type: 'string' } }, required: ['email'] }
  }
]

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

const call = (name, args) => {
  if (name === 'search_orders') {
    return { content: [{ type: 'text', text: JSON.stringify([{ id: 'o1', email: args.email }]) }] }
  }
  if (name === 'refund_order') {
    return args.id === 'o1'
      ? { content: [{ type: 'text', text: 'refunded o1' }] }
      : { content: [{ type: 'text', text: `no order ${args.id}` }], isError: true }
  }
  if (name === 'delete_customer') {
    return { content: [{ type: 'text', text: `deleted ${args.email}` }] }
  }
  return undefined
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  if (message.id === undefined) {
    return
  }
  if (message.method === 'initialize') {
    send({
      id: message.id,
      result: {
        protocolVersion: message.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'orders', version: '1' }
      }
    })
    send({ id: 'server-ping', method: 'ping' })
  } else if (message.method === 'tools/list') {
    const page =
      message.params?.cursor === 'next' ? { tools: tools.slice(2) } : { tools: tools.slice(0, 2), nextCursor: 'next' }
    send({ id: message.id, result: page })
  } else if (message.method === 'tools/call') {
    if (message.params.arguments?.crash === true) {
      process.exit(5)
    }
    const result = call(message.params.name, message.params.arguments ?? {})
    send(
      result === undefined
        ? { id: message.id, error: { code: -32602, message: `unknown tool ${message.params.name}` } }
        : { id: message.id, result }
    )
  } else {
    send({ id: message.id, error: { code: -32601, message: 'method not found' } })
  }
})
