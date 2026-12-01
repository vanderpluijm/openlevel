import type { CreateMessageInput } from './anthropic'
import { createOpenRouterClient } from './openrouter'

function captureFetch(reply: unknown) {
  const state: { url?: unknown; init?: RequestInit } = {}
  const fetchImpl = (async (url: unknown, init: RequestInit) => {
    state.url = url
    state.init = init
    return { ok: true, json: async () => reply } as Response
  }) as unknown as typeof fetch
  return { state, fetchImpl }
}

const baseInput: CreateMessageInput = {
  apiKey: 'sk-or-test',
  model: 'anthropic/claude-sonnet-5.5',
  system: 'Use CRM tools.',
  messages: [{ role: 'user', content: 'Find Jane.' }],
  tools: [
    { name: 'search_contacts', description: 'Search contacts.', input_schema: { type: 'object', properties: {} } },
  ],
}

test('posts an OpenAI-compatible OpenRouter request', async () => {
  const { state, fetchImpl } = captureFetch({ choices: [{ finish_reason: 'stop', message: { content: 'Found Jane.' } }] })
  const result = await createOpenRouterClient(fetchImpl).createMessage(baseInput)
  expect(state.url).toBe('https://openrouter.ai/api/v1/chat/completions')
  expect(state.init?.headers).toMatchObject({ authorization: 'Bearer sk-or-test' })
  const body = JSON.parse(state.init?.body as string)
  expect(body.model).toBe('anthropic/claude-sonnet-5.5')
  expect(body.max_tokens).toBe(1024)
  expect(body).not.toHaveProperty('max_completion_tokens')
  expect(body.messages[0]).toEqual({ role: 'system', content: 'Use CRM tools.' })
  expect(body.tools[0].function.name).toBe('search_contacts')
  expect(result.content).toEqual([{ type: 'text', text: 'Found Jane.' }])
})

test('normalizes tool calls and sends matching tool result ids', async () => {
  const first = captureFetch({
    choices: [{ finish_reason: 'tool_calls', message: {
      content: 'Checking.',
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'search_contacts', arguments: '{"query":"Jane"}' } }],
    } }],
  })
  const result = await createOpenRouterClient(first.fetchImpl).createMessage(baseInput)
  expect(result.content).toEqual([
    { type: 'text', text: 'Checking.' },
    { type: 'tool_use', id: 'call_1', name: 'search_contacts', input: { query: 'Jane' } },
  ])

  const second = captureFetch({ choices: [{ finish_reason: 'stop', message: { content: 'Done.' } }] })
  await createOpenRouterClient(second.fetchImpl).createMessage({
    ...baseInput,
    messages: [
      ...baseInput.messages,
      { role: 'assistant', content: result.content },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: '{"name":"Jane"}' }] },
    ],
  })
  const body = JSON.parse(second.state.init?.body as string)
  expect(body.messages.at(-2).tool_calls[0].id).toBe('call_1')
  expect(body.messages.at(-1)).toEqual({ role: 'tool', tool_call_id: 'call_1', content: '{"name":"Jane"}' })
})

test('throws a status-only error without exposing the API key', async () => {
  const fetchImpl = (async () => ({ ok: false, status: 401 }) as Response) as unknown as typeof fetch
  await expect(createOpenRouterClient(fetchImpl).createMessage(baseInput)).rejects.toThrow('openrouter createMessage failed: 401')
})
