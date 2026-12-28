import test from 'node:test'
import assert from 'node:assert/strict'
import { rehearse, rewrite } from '../packages/core/dist/index.js'
import { apply } from '../packages/dsh/dist/index.js'

const replies = ['why?', 'because', 'how?', 'details', 'final']

test('follow-ups see earlier explanations, rewrite sees both', async () => {
  const calls = []
  const trial = await rehearse(async (stage, prompt) => {
    calls.push({stage, prompt})
    return ['draft', ...replies][calls.length - 1]
  })
  assert.deepEqual(calls.map(c => c.stage), ['draft','predict','answer','predict','answer'])
  assert.match(calls[3].prompt, /because/)
  assert.match(rewrite(trial), /details/)
  assert.match(rewrite(trial), /why\?/)
})
test('empty, repeated or oversized predictions stop early', async () => {
  for (const stop of ['null', 'why?', 'a'.repeat(401)]) {
    const answers = ['draft', 'why?', 'because', stop]
    const trial = await rehearse(async () => answers.shift())
    assert.equal(trial.rounds.length, 1)
  }
})
test('cancellation prevents the next generation', async () => {
  const abort = new AbortController()
  let count = 0
  await assert.rejects(rehearse(async () => {
    count++
    abort.abort()
    return 'draft'
  }, abort.signal), { name: 'AbortError' })
  assert.equal(count, 1)
})

async function* chunks(text, kind = 'stop') {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'finish', reason: { kind } }
}
function host(outputs = [...replies]) {
  const hooks = {}, requests = [], messages = []
  let command
  const agent = {session: {id: 'one'}, followup: m => messages.push(m)}
  apply({
    commands: { register: c => { command = c } },
    on(name, handler, options) {
      if (name === 'llm/stream') assert.equal(options.prepend, true)
      hooks[name] = handler
    },
    logger: { warn() {} },
    llm: { stream(request) {
      requests.push(request)
      const response = outputs.shift()
      return typeof response === 'string' ? chunks(response) : response()
    }}
  })
  return {
    hooks, requests, messages, agent,
    ask: (rawInput = 'question') => command.handler({ agent, rawInput, attachments: [] }),
    run: (extra = {}, kind = 'stop') => Array.fromAsync(hooks['llm/stream'](
      Object.freeze({sessionId: 'one', messages: Object.freeze([...messages]), tools: [{name:'write'}], ...extra}),
      () => chunks('draft', kind)))
  }
}
test('dsh emits only the final answer and leaves the next turn untouched', async () => {
  const h = host()
  assert.equal(h.ask(' ').kind, 'error')
  h.ask()
  assert.equal((await h.run({purpose:'session-title'}))[0].text, 'draft')
  assert.equal((await h.run({sessionId:'other'}))[0].text, 'draft')
  assert.equal((await h.run())[0].text, 'final')
  assert.equal(h.requests.length, 5)
  assert.ok(h.requests.every(r => !r.tools && !r.sessionId && !r.toolHistory))
  assert.equal(h.messages.length, 1)
  assert.equal(h.messages[0].content[0].text, 'question')
  assert.equal((await h.run())[0].text, 'draft')
  assert.equal(h.requests.length, 5)
})
test('host tool steps pass through and the trial reuses tool results', async () => {
  const h = host()
  h.ask()
  assert.equal((await h.run({}, 'tool-calls')).at(-1).reason.kind,'tool-calls')
  assert.equal(h.requests.length, 0)
  h.messages.push({role:'tool',content:[{type:'text',text:'evidence'}]})
  assert.equal((await h.run())[0].text, 'final')
  assert.ok(h.requests.every(r => r.messages[1] === h.messages[1]))
})
test('two queued questions stay independent', async () => {
  const h = host([...replies,...replies])
  h.ask('one')
  const first = [...h.messages]
  h.ask('two')
  await h.run({messages:first})
  await h.run()
  assert.equal(h.requests.length, 10)
})
test('failed trial falls back once without a second ordinary request', async () => {
  const h = host([() => chunks('', 'error')])
  h.ask()
  assert.equal((await h.run())[0].text,'draft')
  await h.run()
  assert.equal(h.requests.length, 1)
})
test('aborted stream never commits draft as a fallback', async () => {
  const h = host()
  h.ask()
  await assert.rejects(h.run({signal:AbortSignal.abort()}),{name:'AbortError'})
  h.hooks['agent/status']({agent:h.agent,status:'idle'})
  await h.run()
  assert.equal(h.requests.length, 0)
})
test('a simulated tool request cannot execute', async () => {
  const h = host([...replies.slice(0,4),async function* () {
    yield {type:'block-start',blockType:'tool-call',index:0}
  }])
  h.ask()
  assert.equal((await h.run())[0].text, 'draft')
})

