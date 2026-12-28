import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'

test('Pi RPC sends six requests, then one with clean history', { timeout: 30000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rehearsal-pi-'))
  const responses = ['trial-draft', 'gap-one', 'answer-one', 'gap-two', 'answer-two', 'FINAL', 'NORMAL']
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const content = responses[requests.length] ?? 'unexpected'
    requests.push(body)
    res.writeHead(200, {'content-type':'text/event-stream'})
    for (const [delta, finish_reason] of [[{role:'assistant', content}, null], [{}, 'stop']]) {
      const data = { id: 'chatcmpl-test', object:'chat.completion.chunk', created:1, model:'demo',
        choices: [{index:0, delta, finish_reason}] }
      res.write('data: ' + JSON.stringify(data) + '\n\n')
    }
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  writeFileSync(join(dir, 'models.json'), JSON.stringify({providers:{fixture:{
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    api:'openai-completions', apiKey:'test',
    models:[{id:'demo', name:'demo', contextWindow:65536, maxTokens:4096}]
  }}}))
  const proc = spawn(process.execPath, [
    'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js', '--mode','rpc',
    '--provider','fixture','--model','demo','--no-session','--no-tools',
    '-e','./packages/pi/dist/index.js'
  ], {env:{ ...process.env, PI_CODING_AGENT_DIR:dir }})
  t.after(async () => {
    if (proc.exitCode === null && !proc.signalCode) {
      const done = once(proc, 'exit')
      proc.kill()
      await done
    }
    server.close()
    rmSync(dir, {recursive:true, force:true, maxRetries:3})
  })
  const prompt = message => proc.stdin.write(JSON.stringify({type:'prompt', message})+'\n')
  prompt('/rehearse example')
  let turns = 0
  for await (const line of createInterface({input:proc.stdout})) {
    const event = JSON.parse(line)
    if (event.type !== 'agent_end') continue
    assert.doesNotMatch(line, /trial-draft|gap-one|gap-two|answer-one|answer-two/)
    if (++turns === 1) {
      assert.equal(requests.length, 6)
      assert.match(line, /FINAL/)
      assert.match(requests[5], /gap-two/)
      prompt('next-turn')
    } else break
  }
  assert.equal(turns, 2)
  assert.equal(requests.length, 7)
  assert.match(requests[6], /FINAL/)
  assert.doesNotMatch(requests[6], /trial-draft|gap-one|gap-two|answer-one|answer-two|private trial/)
})

