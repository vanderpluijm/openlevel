import type { AnthropicTool, ClaudeClient, ContentBlock, CreateMessageInput, MessageParam } from './anthropic'

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions'

interface OpenRouterToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

type OpenRouterMessage =
  | { role: 'system' | 'user' | 'assistant'; content: string | null; tool_calls?: OpenRouterToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

function toTools(tools: AnthropicTool[]) {
  return tools.map((tool) => ({
    type: 'function' as const,
    function: { name: tool.name, description: tool.description, parameters: tool.input_schema },
  }))
}

function toMessages(system: string, messages: MessageParam[]): OpenRouterMessage[] {
  const out: OpenRouterMessage[] = [{ role: 'system', content: system }]
  for (const message of messages) {
    if (typeof message.content === 'string') {
      out.push({ role: message.role, content: message.content })
      continue
    }
    if (message.role === 'assistant') {
      const text = message.content
        .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
        .map((block) => block.text)
        .join('\n')
      const toolCalls: OpenRouterToolCall[] = message.content
        .filter((block): block is Extract<ContentBlock, { type: 'tool_use' }> => block.type === 'tool_use')
        .map((block) => ({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: JSON.stringify(block.input) },
        }))
      out.push({ role: 'assistant', content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) })
      continue
    }
    for (const block of message.content) {
      if (block.type === 'tool_result') {
        out.push({ role: 'tool', tool_call_id: block.tool_use_id, content: block.content })
      } else if (block.type === 'text') {
        out.push({ role: 'user', content: block.text })
      }
    }
  }
  return out
}

function parseArguments(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** OpenRouter transport normalized to OpenLevel's existing internal model contract. */
export function createOpenRouterClient(fetchImpl: typeof fetch = fetch): ClaudeClient {
  return {
    async createMessage(input: CreateMessageInput) {
      const body: Record<string, unknown> = {
        model: input.model,
        messages: toMessages(input.system, input.messages),
        // OpenRouter accepts max_tokens across the provider families in our
        // selector. Several open models (GLM, Qwen, Llama, MiniMax, Kimi,
        // DeepSeek Flash, Gemini) do not advertise max_completion_tokens.
        max_tokens: input.maxTokens ?? 1024,
      }
      if (input.tools?.length) {
        body.tools = toTools(input.tools)
        body.tool_choice = 'auto'
      }
      const res = await fetchImpl(OPENROUTER_CHAT_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${input.apiKey}`,
          'content-type': 'application/json',
          'http-referer': 'https://openlevel.app',
          'x-title': 'OpenLevel',
        },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(`openrouter createMessage failed: ${res.status}`)
      const data = (await res.json()) as {
        choices?: Array<{
          finish_reason?: string | null
          message?: { content?: string | null; tool_calls?: OpenRouterToolCall[] }
        }>
      }
      const choice = data.choices?.[0]
      const content: ContentBlock[] = []
      if (choice?.message?.content) content.push({ type: 'text', text: choice.message.content })
      for (const call of choice?.message?.tool_calls ?? []) {
        if (call.type !== 'function' || !call.id || !call.function?.name) continue
        content.push({
          type: 'tool_use',
          id: call.id,
          name: call.function.name,
          input: parseArguments(call.function.arguments),
        })
      }
      return { stopReason: choice?.finish_reason ?? null, content }
    },
  }
}
