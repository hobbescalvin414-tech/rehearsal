import {test} from 'node:test'
import assert from 'node:assert/strict'
import plugin from '../packages/pi/dist/index.js'

process.env.REHEARSAL_CODEX_CONFIG = 'test/prediction.json'
test('Pi transforms a copy once, then drops notes after the turn', async () => {
  const hooks = {}
  const calls = []
  const ctx = {
    model:{}, getSystemPrompt:()=> 'system', ui:{setStatus(){}, notify:assert.fail},
    modelRegistry:{complete:async (_,request)=>{
      calls.push(request)
      return {role:'assistant',stopReason:'stop',content:[{type:'text',text:['draft',JSON.stringify({suggestion:'what?'}),'one',JSON.stringify({suggestion:'how?'}),'two'][calls.length-1]}]}
    }}
  }
  plugin({
    on: (name,handler) => {hooks[name]=handler},
    registerCommand(){},
    registerShortcut: (_,spec)=>{hooks.toggle=spec.handler}
  })
  const event = {messages:Object.freeze([{role:'user',content:'hello',timestamp:0}])}
  hooks.toggle(ctx)
  hooks.before_agent_start({messageType:'user'},ctx)
  const result = await hooks.context(event,ctx)
  assert.equal(event.messages.length,1)
  assert.match(result.messages.at(-3).content,/how\?/)
  await hooks.context(event,ctx)
  assert.equal(calls.length,5)
  assert.ok(calls.every(c=>c.tools.length===0))
  hooks.agent_end()
  hooks.before_agent_start({messageType:'user'},ctx)
  assert.equal(await hooks.context(event,ctx),undefined)
})

