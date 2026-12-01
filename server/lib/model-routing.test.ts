import { routeModel } from './model-routing'

test('routes cheap lookups deterministically with explicit fallbacks', () => {
  const decision = routeModel('How many open tasks do I have?', [], 'auto')
  expect(decision).toMatchObject({
    mode: 'auto',
    taskClass: 'lookup',
    riskLevel: 'standard',
    chosenModel: 'qwen/qwen3.7-flash',
  })
  expect(decision.fallbackModels).toEqual(['anthropic/claude-haiku-5.5', 'openai/gpt-6.2-sol'])
  expect(decision.promptHash).toMatch(/^[a-f0-9]{64}$/)
})

test('routes change intent to the strongest tool-following pair', () => {
  const decision = routeModel('Book Jane and add a follow-up task', [], 'auto')
  expect(decision).toMatchObject({
    riskLevel: 'elevated',
    chosenModel: 'anthropic/claude-sonnet-5.5',
  })
  expect(decision.fallbackModels).toEqual(['openai/gpt-6.2-astra'])
})

test('manual selection is honored and has no silent fallback', () => {
  const decision = routeModel('Analyze this pipeline', [], 'z-ai/glm-5.3')
  expect(decision).toMatchObject({ mode: 'manual', chosenModel: 'z-ai/glm-5.3' })
  expect(decision.fallbackModels).toEqual([])
})

test('the general chain ends in the Grok fallback under policy 1.1.0', () => {
  const decision = routeModel('Tell me about my business this week.', [], 'auto')
  expect(decision).toMatchObject({
    taskClass: 'general',
    chosenModel: 'openai/gpt-6.2-sol',
  })
  expect(decision.fallbackModels).toEqual(['anthropic/claude-sonnet-5.5', 'z-ai/glm-5.3', 'x-ai/grok-4.7'])
  expect(decision.policyVersion).toBe('openlevel-router/1.1.0')
})
