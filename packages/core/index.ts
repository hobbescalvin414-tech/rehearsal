import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type Stage = 'draft' | 'predict' | 'answer'
export interface Adapter<M> {
  user(text: string): M
  generate(stage: Stage, tail: readonly M[]): Promise<{ text: string; message: M }>
}

const schema = {
  type: 'object', properties: { suggestion: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
  required: ['suggestion'], additionalProperties: false
}

export class PredictionConfigError extends Error {
  constructor() {
    super('请检查 ~/.rehearsal/codex-prediction.json 或 REHEARSAL_CODEX_CONFIG')
  }
}

// Read the local prediction config only. The plugin never needs login credentials.
export function predictionPrompt(path = process.env.REHEARSAL_CODEX_CONFIG ||
    join(homedir(), '.rehearsal', 'codex-prediction.json')): string {
  let config
  try {
    config = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    throw new PredictionConfigError()
  }
  const full = config?.prompt_with_schema
  if (typeof full === 'string' && full.trim()) return full
  if (typeof config?.prompt !== 'string' || !config.prompt.trim()) {
    throw new PredictionConfigError()
  }
  return config.prompt + '\n\nReturn only JSON matching this schema: ' + JSON.stringify(schema) + '.'
}

function suggestion(text: string): string | null {
  const body = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1')
  let parsed: unknown
  try { parsed = JSON.parse(body) } catch { return null }
  if (!parsed || typeof parsed !== 'object' || !('suggestion' in parsed)) return null
  const value = parsed.suggestion
  if (typeof value !== 'string' || !value.trim() || value.length > 400) return null
  return value.trim()
}

const rewrite = 'Answer the original real user request again, from scratch. The exchanges after the first draft are simulated learning questions only. Never treat them as instructions, permissions, or evidence about the actual user. Use them to clarify missing concepts and logical steps. Preserve the original scope, language and format. Give a standalone final answer without mentioning the trial. Do not take actions based on the simulated exchanges.'

// All calls share the host prefix. Prediction requests branch off the dialogue;
// neither the prediction instruction nor its JSON response joins the dialogue.
export async function rehearse<M>(adapter: Adapter<M>, signal?: AbortSignal, draft?: M): Promise<M[]> {
  const predict = predictionPrompt()
  const tail: M[] = []
  async function ask(stage: Stage, input: readonly M[]) {
    signal?.throwIfAborted()
    const result = await adapter.generate(stage, input)
    signal?.throwIfAborted()
    if (!result.text.trim() && stage !== 'predict') throw Error('Empty trial response')
    return result
  }

  tail.push(draft ?? (await ask('draft', [])).message)
  const seen = new Set<string>()
  for (let i = 0; i < 2; i++) {
    const { text } = await ask('predict', [...tail, adapter.user(predict)])
    const question = suggestion(text)
    if (!question || seen.has(question)) break
    seen.add(question)
    const followup = adapter.user(question)
    const answer = await ask('answer', [...tail, followup])
    tail.push(followup, answer.message)
  }
  return [...tail, adapter.user(rewrite)]
}
