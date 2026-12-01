import { createHash } from 'node:crypto'
import { nanoid } from 'nanoid'
import type { Database } from '../db/database'
import type { OperatorChatTurn, OperatorModel } from './operator-assistant'

// Bump whenever the route tables below change, so ai_routing_decisions rows
// stay interpretable after the fact: same version, same behavior.
export const ROUTING_POLICY_VERSION = 'openlevel-router/1.1.0'
export type RoutingMode = 'auto' | 'manual'
export type TaskClass = 'lookup' | 'analysis' | 'technical' | 'long_context' | 'general'
export type RiskLevel = 'standard' | 'elevated'

export interface RoutingDecision {
  id: string
  policyVersion: string
  mode: RoutingMode
  taskClass: TaskClass
  riskLevel: RiskLevel
  chosenModel: OperatorModel
  candidates: Array<{ model: OperatorModel; reason: string }>
  fallbackModels: OperatorModel[]
  promptHash: string
}

const ROUTES: Record<TaskClass, OperatorModel[]> = {
  lookup: ['qwen/qwen3.7-flash', 'anthropic/claude-haiku-5.5', 'openai/gpt-6.2-sol'],
  analysis: ['anthropic/claude-sonnet-5.5', 'openai/gpt-6.2-astra', 'deepseek/deepseek-v4-pro'],
  technical: ['openai/gpt-6.2-astra', 'anthropic/claude-sonnet-5.5', 'qwen/qwen4-max'],
  long_context: ['moonshotai/kimi-k3.1-pro', 'anthropic/claude-sonnet-5.5', 'qwen/qwen4-max'],
  // Grok 4.7 joins as the final general fallback: the picker classifies it as a
  // generalist and it only fires when every preferred provider fails.
  general: ['openai/gpt-6.2-sol', 'anthropic/claude-sonnet-5.5', 'z-ai/glm-5.3', 'x-ai/grok-4.7'],
}

const REASONS: Record<TaskClass, string> = {
  lookup: 'fast, economical structured lookup',
  analysis: 'reliable multi-step CRM analysis and tool use',
  technical: 'strong technical reasoning and structured output',
  long_context: 'long-context synthesis with capable fallbacks',
  general: 'balanced general-purpose performance',
}

function classify(message: string, history: OperatorChatTurn[]): TaskClass {
  const text = message.toLowerCase()
  const contextChars = history.reduce((sum, turn) => sum + turn.content.length, 0) + message.length
  if (contextChars > 12_000) return 'long_context'
  if (/\b(code|api|sql|bug|debug|typescript|javascript|schema|database|webhook)\b/.test(text)) return 'technical'
  if (/\b(analy[sz]e|compare|strategy|plan|forecast|why|recommend|prioriti[sz]e)\b/.test(text)) return 'analysis'
  if (/\b(list|find|show|count|how many|when|where|lookup|which)\b/.test(text)) return 'lookup'
  return 'general'
}

function elevatedRisk(message: string): boolean {
  return /\b(send|delete|remove|book|move|change|update|create|add|tag|publish|cancel|refund|charge)\b/i.test(message)
}

export function routeModel(
  message: string,
  history: OperatorChatTurn[],
  requested: OperatorModel | 'auto',
): RoutingDecision {
  const taskClass = classify(message, history)
  const riskLevel: RiskLevel = elevatedRisk(message) ? 'elevated' : 'standard'
  const mode: RoutingMode = requested === 'auto' ? 'auto' : 'manual'
  let ordered = requested === 'auto' ? ROUTES[taskClass] : [requested]
  // Change-oriented prompts use the strongest tool-following pair even when
  // their wording otherwise resembles a cheap lookup.
  if (requested === 'auto' && riskLevel === 'elevated') {
    ordered = ['anthropic/claude-sonnet-5.5', 'openai/gpt-6.2-astra']
  }
  const unique = [...new Set(ordered)] as OperatorModel[]
  return {
    id: nanoid(),
    policyVersion: ROUTING_POLICY_VERSION,
    mode,
    taskClass,
    riskLevel,
    chosenModel: unique[0]!,
    candidates: unique.map((model, index) => ({
      model,
      reason: index === 0 ? REASONS[taskClass] : `fallback ${index}: provider/model failure`,
    })),
    fallbackModels: unique.slice(1),
    promptHash: createHash('sha256').update(message.trim()).digest('hex'),
  }
}

export async function startRoutingAudit(
  db: Database,
  locationId: string,
  operatorId: string | null,
  decision: RoutingDecision,
): Promise<void> {
  await db.query(
    `INSERT INTO ai_routing_decisions
       (id, location_id, operator_id, policy_version, mode, task_class, risk_level,
        prompt_hash, chosen_model, candidates, attempts, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'started')`,
    [
      decision.id,
      locationId,
      operatorId,
      decision.policyVersion,
      decision.mode,
      decision.taskClass,
      decision.riskLevel,
      decision.promptHash,
      decision.chosenModel,
      JSON.stringify(decision.candidates),
      JSON.stringify([]),
    ],
  )
}

export async function finishRoutingAudit(
  db: Database,
  decisionId: string,
  chosenModel: OperatorModel,
  attempts: Array<Record<string, unknown>>,
  status: 'completed' | 'failed',
): Promise<void> {
  await db.query(
    `UPDATE ai_routing_decisions
     SET chosen_model=$2, attempts=$3, status=$4, completed_at=now()
     WHERE id=$1`,
    [decisionId, chosenModel, JSON.stringify(attempts), status],
  )
}
