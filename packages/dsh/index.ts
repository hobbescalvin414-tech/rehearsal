import { randomUUID } from 'node:crypto'
import type { GenerateOptions, StreamChunk, UserMessage } from '@deepseek-ai/dsh-llm'
import { rehearse, PredictionConfigError } from '../core/index.ts'

export const name = 'dsh-rehearsal'
export const inject = ['llm', 'commands']
type Stream = AsyncIterable<StreamChunk>
type Agent = { session: { id: string }; followup(message: UserMessage): void }
type Command = { agent: Agent; rawInput: string; attachments: UserMessage['content'] }
interface Host {
  commands: { register(spec: {
    name: string; definitionId: string; description: string
    input: { hint: string; attachments: boolean }
    handler(command: Command): { kind: 'success' | 'error'; text: string }
  }): void }
  llm: { stream(request: GenerateOptions): Stream }
  on(event: 'llm/stream', handler: (request: GenerateOptions, next: () => Stream) => Stream, options: { prepend: boolean }): void
  on(event: 'agent/disposed', handler: (payload: { agent: Agent }) => void): void
  on(event: 'agent/status', handler: (payload: { agent: Agent; status: string }) => void): void
  logger: { warn(message: string): void }
}

function text(chunks: StreamChunk[]) {
  const blocks = chunks.flatMap(c => c.type === 'block-end' && c.block.type === 'text' ? [c.block.text] : [])
  return blocks.length ? blocks.join('\n') : chunks.flatMap(c => c.type === 'text-delta' ? [c.text] : []).join('')
}

// A new auxiliary call, never a mutation of the frozen loop request.
// No tools or tool-history declarations are forwarded to simulated turns.
type Message = GenerateOptions['messages'][number]
function auxiliary(request: GenerateOptions, tail: readonly Message[]): GenerateOptions {
  const { provider, model, reasoningEffort, signal, messages } = request
  return { provider, model, reasoningEffort, signal, messages: [...messages, ...tail] }
}

function assistant(request: GenerateOptions, response: string): Message {
  return {
    id: randomUUID() as UserMessage['id'], role: 'assistant',
    source: { kind: 'model', provider: request.provider, model: request.model },
    content: [{ type: 'text', text: response }]
  }
}

async function collect(stream: Stream, signal?: AbortSignal) {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) {
    signal?.throwIfAborted()
    chunks.push(chunk)
  }
  return chunks
}

export function apply(ctx: Host) {
  const pending = new Map<string, Set<string>>()
  ctx.commands.register({
    name: 'rehearse', definitionId: name, description: '本次回答前试讲两轮',
    input: { hint: '问题', attachments: true },
    handler({ agent, rawInput, attachments }) {
      const question = rawInput.trim()
      if (!question) return { kind: 'error', text: '请输入要讲解的问题。' }
      const session = agent.session.id
      const id = randomUUID() as UserMessage['id']
      const ids = pending.get(session) ?? new Set<string>()
      pending.set(session, ids)
      ids.add(id)
      try {
        agent.followup(Object.freeze({
          id, role: 'user', source: Object.freeze({ kind: 'user' }),
          content: Object.freeze([...attachments, Object.freeze({ type: 'text', text: question })])
        }))
      } catch (error) {
        ids.delete(id)
        if (!ids.size) pending.delete(session)
        throw error
      }
      return { kind: 'success', text: '已启用本次试讲' }
    }
  })
  ctx.on('agent/disposed', ({ agent }) => { pending.delete(agent.session.id) })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') pending.delete(agent.session.id)
  })
  ctx.on('llm/stream', (request, next) => {
    const session = request.sessionId
    if (!session || request.purpose || !pending.has(session)) return next()
    const ids = pending.get(session)!
    const question = request.messages.findLast(m => m.role === 'user' && m.source?.kind === 'user')
    if (!question?.id || !ids.has(question.id)) return next()
    return run(request, next, question.id, ids)
  }, { prepend: true })

  async function* run(request: GenerateOptions, next: () => Stream, id: string, ids: Set<string>): Stream {
    const { signal } = request
    // Keep real tool calls in the host's normal approval, logging and execution loop.
    const draft = await collect(next(), signal)
    const end = draft.at(-1)
    if (end?.type === 'finish' && end.reason.kind === 'tool-calls') {
      yield* draft
      return
    }
    ids.delete(id)
    if (end?.type !== 'finish' || end.reason.kind !== 'stop' || !text(draft).trim()) {
      yield* draft
      return
    }
    let emitted = false
    try {
      const tail = await rehearse<Message>({
        user: value => ({ role: 'user', content: [{ type: 'text', text: value }] }),
        async generate(_stage, branch) {
          const chunks = await collect(ctx.llm.stream(auxiliary(request, branch)), signal)
          const last = chunks.at(-1)
          if (last?.type !== 'finish' || last.reason.kind !== 'stop') throw Error('Incomplete trial')
          const value = text(chunks)
          return { text: value, message: assistant(request, value) }
        }
      }, signal, assistant(request, text(draft)))
      for await (const chunk of ctx.llm.stream(auxiliary(request, tail))) {
        signal?.throwIfAborted()
        if (chunk.type === 'tool-call-delta' ||
            (chunk.type === 'block-start' && chunk.blockType === 'tool-call') ||
            (chunk.type === 'block-end' && chunk.block.type === 'tool-call')) {
          throw Error('Unexpected tool in private response')
        }
        if (!emitted && chunk.type === 'finish' && chunk.reason.kind === 'error') throw Error('Rewrite failed')
        emitted = true
        yield chunk
      }
      if (!emitted) throw Error('Missing rewrite')
    } catch (error) {
      if (signal?.aborted || emitted) throw error
      ctx.logger.warn(error instanceof PredictionConfigError
        ? error.message : 'Rehearsal failed before output. Returning original response.')
      yield* draft
    }
  }
}
