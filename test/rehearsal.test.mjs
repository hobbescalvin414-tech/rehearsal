import test from 'node:test'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { rehearse, predictionPrompt } from '../packages/core/dist/index.js'
import { apply } from '../packages/dsh/dist/index.js'

process.env.REHEARSAL_CODEX_CONFIG = 'test/prediction.json'
const predict = suggestion => JSON.stringify({ suggestion })
const replies = [predict('why?'), 'because', predict('how?'), 'details', 'final']

function fixture(outputs, calls = []) {
  return {
    user: content => ({role: 'user', content}),
    async generate(stage, tail) {
      calls.push({stage, tail})
      const text = outputs.shift()
      return { text, message: {role: 'assistant', content: text} }
    }
  }
}

test('prediction branches share exact dialogue prefixes and stay out of the rewrite', async () => {
  const calls = []
  const tail = await rehearse(fixture(['draft', ...replies], calls))
  assert.deepEqual(calls.map(c => c.stage), ['draft','predict','answer','predict','answer'])
  assert.deepEqual(calls[0].tail, [])
  assert.ok(predictionPrompt().startsWith('Fixture: predict the next message.'))
  for (const i of [1,3]) {
    assert.equal(calls[i].tail.at(-1).content, predictionPrompt())
    assert.deepEqual(calls[i].tail.slice(0,-1), tail.slice(0,i))
    assert.deepEqual(calls[i+1].tail, tail.slice(0,i+1))
  }
  assert.deepEqual(tail.slice(0,-1).map(m=>m.content), ['draft','why?','because','how?','details'])
  assert.deepEqual(tail.map(m=>m.role), ['assistant','user','assistant','user','assistant','user'])
})
test('the final request refers to learning difficulties only after a follow-up', async () => {
  const direct = await rehearse(fixture(['draft', predict(null)]))
  assert.equal(direct.at(-1).content, '现在请重新给我讲一遍最开始的问题。')
  const trial = await rehearse(fixture(['draft', predict('why?'), 'because', predict(null)]))
  assert.match(trial.at(-1).content, /前面我追问的那些地方/)
  assert.match(trial.at(-1).content, /只阅读这一次回答/)
})
test('null, invalid, repeated or oversized predictions stop early', async () => {
  for (const stop of [predict(null), predict('why?'), predict('a'.repeat(401)), 'no JSON', '{}']) {
    const tail = await rehearse(fixture(['draft', predict('why?'), 'because', stop]))
    assert.equal(tail.length, 4)
  }
})
test('a clean installation can predict without a private prompt file', () => {
  const env = {...process.env, HOME: process.cwd(), USERPROFILE: process.cwd()}
  delete env.REHEARSAL_CODEX_CONFIG
  const result = execFileSync(process.execPath, ['--input-type=module', '-e',
    "import {predictionPrompt} from './packages/core/dist/index.js';console.log(predictionPrompt())"
  ], {env,encoding:'utf8'})
  assert.match(result, /追问/)
  assert.match(result, /suggestion/)
})
test('missing explicit config reports the local setting', () => {
  assert.throws(() => predictionPrompt('test/missing-config.json'), /REHEARSAL_CODEX_CONFIG/)
})
test('cancellation prevents the next generation', async () => {
  const abort = new AbortController()
  let count = 0
  await assert.rejects(rehearse({async generate() {
    count++
    abort.abort()
    return { text: 'draft', message: 'draft' }
  }}, abort.signal), { name: 'AbortError' })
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
  const last = h.requests.at(-1).messages
  for (const [index,r] of h.requests.entries()) {
    const prefix = r.messages.slice(0, index % 2 === 0 ? -1 : undefined)
    assert.deepEqual(prefix, last.slice(0, prefix.length))
  }
  assert.deepEqual(last.slice(1,-1).map(m=>m.content[0].text), ['draft','why?','because','how?','details'])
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

