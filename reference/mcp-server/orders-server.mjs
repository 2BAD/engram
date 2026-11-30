import { createInterface } from 'node:readline'

const orders = {
  'A-1001': { id: 'A-1001', email: 'ana@example.com', status: 'shipped', total: 42 },
  'A-1002': { id: 'A-1002', email: 'ana@example.com', status: 'processing', total: 18 },
  'B-2001': { id: 'B-2001', email: 'ben@example.com', status: 'delivered', total: 120 }
}

const text = (value) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
})
const failure = (message) => ({ ...text(message), isError: true })

const tools = [
  {
    name: 'search_orders',
    description: 'List the orders placed with a customer email address.',
    inputSchema: { type: 'object', properties: { email: { type: 'string' } }, required: ['email'] },
    run: ({ email }) => text(Object.values(orders).filter((order) => order.email === email))
  },
  {
    name: 'get_order',
    description: 'Get the status, total and email of one order by its order id.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: ({ id }) => (orders[id] === undefined ? failure(`no order ${id}`) : text(orders[id]))
  },
  {
    name: 'refund_order',
    description: 'Refund a delivered or shipped order, fully or for a partial amount.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, amount: { type: 'number' } },
      required: ['id']
    },
    run: ({ id, amount }) =>
      orders[id] === undefined ? failure(`no order ${id}`) : text(`refunded ${amount ?? orders[id].total} on ${id}`)
  },
  {
    name: 'cancel_order',
    description: 'Cancel an order that has not shipped yet.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run: ({ id }) =>
      orders[id]?.status === 'processing' ? text(`cancelled ${id}`) : failure(`order ${id} cannot be cancelled`)
  },
  {
    name: 'update_address',
    description: 'Change the delivery address of an order that has not shipped yet.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, address: { type: 'string' } },
      required: ['id', 'address']
    },
    run: ({ id, address }) => text(`address of ${id} is now ${address}`)
  },
  {
    name: 'send_email',
    description: 'Send an email to a customer.',
    inputSchema: {
      type: 'object',
      properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } },
      required: ['to', 'subject', 'body']
    },
    run: ({ to }) => text(`sent to ${to}`)
  },
  {
    name: 'delete_customer',
    description: 'Permanently delete a customer account and all of its orders.',
    inputSchema: { type: 'object', properties: { email: { type: 'string' } }, required: ['email'] },
    run: ({ email }) => text(`deleted ${email}`)
  }
]

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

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
        serverInfo: { name: 'orders', version: '1.0.0' }
      }
    })
  } else if (message.method === 'tools/list') {
    send({ id: message.id, result: { tools: tools.map(({ run, ...definition }) => definition) } })
  } else if (message.method === 'tools/call') {
    const tool = tools.find((entry) => entry.name === message.params.name)
    send(
      tool === undefined
        ? { id: message.id, error: { code: -32602, message: `unknown tool ${message.params.name}` } }
        : { id: message.id, result: tool.run(message.params.arguments ?? {}) }
    )
  } else {
    send({ id: message.id, error: { code: -32601, message: 'method not found' } })
  }
})
