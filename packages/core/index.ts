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

const builtIn = '根据真实用户的用词、已有知识和最近的讲解，预测他最可能提出的一个简短追问。优先考虑未解释的概念、跳过的推导、设计动机或更简单的替代方案。只提出帮助理解原始问题的疑问，不要求执行任何操作。沿用用户语言。没有值得追问的地方时将 suggestion 设为 null。'
const localConfig = () => join(homedir(), '.rehearsal', 'codex-prediction.json')

// An explicit override must be valid. Fresh installations need no configuration.
export function predictionPrompt(path = process.env.REHEARSAL_CODEX_CONFIG): string {
  let config
  try {
    config = JSON.parse(readFileSync(path ?? localConfig(), 'utf8').replace(/^\uFEFF/, ''))
  } catch (error) {
    if (path !== undefined || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new PredictionConfigError()
    }
    config = { prompt: builtIn }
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

const rewrite = `现在请重新给我讲一遍最开始的问题。

前面我追问的那些地方，都是我在理解这个问题时遇到的困难。

请在这次讲解中自然地解决这些困难，让我只阅读这一次回答就能够理解。`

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
  return [...tail, adapter.user(seen.size ? rewrite : '现在请重新给我讲一遍最开始的问题。')]
}
