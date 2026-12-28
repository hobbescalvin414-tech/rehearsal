import { convertToLlm, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent'
import { rehearse, rewrite } from '../core/index.ts'

export default function rehearsal(pi: ExtensionAPI) {
  let armed = false
  let active = false
  let prepared: string | undefined
  function set(ctx: ExtensionContext, value: boolean) {
    armed = value
    ctx.ui.setStatus('rehearsal', value ? '试讲 ×2 · 下次提问' : undefined)
  }

  pi.registerShortcut('ctrl+alt+r', {
    description: '切换单次试讲',
    handler: ctx => set(ctx, !armed)
  })
  pi.registerCommand('rehearse', {
    description: '切换下次试讲，或 /rehearse 问题',
    handler: async (args, ctx) => {
      if (!args.trim()) return set(ctx, !armed)
      if (!ctx.isIdle()) return ctx.ui.notify('请等待本轮完成', 'warning')
      set(ctx, true)
      try { pi.sendUserMessage(args.trim()) }
      catch (error) { set(ctx, false); throw error }
    }
  })

  pi.on('session_start', (_, ctx) => {
    active = false
    prepared = undefined
    set(ctx, false)
  })
  pi.on('before_agent_start', (event, ctx) => {
    active = armed && event.messageType === 'user'
    prepared = undefined
    if (active) set(ctx, false)
  })
  pi.on('agent_end', () => {
    active = false
    prepared = undefined
  })
  pi.on('context', async (event, ctx) => {
    const model = ctx.model
    if (!active || !model) return
    const signal = ctx.signal
    if (!prepared) {
      active = false
      const messages = convertToLlm(event.messages)
      try {
        const trial = await rehearse(async (stage, instruction) => {
          ctx.ui.setStatus('rehearsal-run', '试讲 · ' + stage)
          const answer = await ctx.modelRegistry.complete(model, {
            systemPrompt: ctx.getSystemPrompt(),
            messages: [...messages, { role: 'user', content: instruction, timestamp: Date.now() }],
            tools: []
          }, { signal })
          if (answer.stopReason !== 'stop') throw Error('Incomplete trial')
          return answer.content.flatMap(c => c.type === 'text' ? [c.text] : []).join('\n')
        }, signal)
        prepared = rewrite(trial)
        active = true
      } catch {
        if (!signal?.aborted) ctx.ui.notify('试讲未完成，使用普通回答', 'warning')
        return
      } finally {
        ctx.ui.setStatus('rehearsal-run', undefined)
      }
    }
    // Keep the real prompt and subsequent tool-call pairs in chronological order.
    const index = event.messages.findLastIndex(m => m.role === 'user')
    if (index < 0) return
    const changed = [...event.messages]
    changed.splice(index + 1, 0, { role: 'user', content: prepared, timestamp: Date.now() })
    return { messages: changed }
  })
}
