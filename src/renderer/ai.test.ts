import { test } from 'node:test'
import assert from 'node:assert/strict'
import { complete, saveSettings } from './ai.ts'

const ndjson = (...lines: object[]) => new Response(lines.map(l => JSON.stringify(l) + '\n').join(''))

test('complete runs tool calls for as many rounds as the model wants, then returns its answer', async () => {
  globalThis.fetch = (async () => new Response(null, { status: 204 })) as typeof fetch
  await saveSettings({ default: { provider: 'openrouter', model: 'm' }, jobs: {} })
  const sent: { messages: { role: string; content: string; id?: string }[]; tools?: unknown[]; system: string }[] = []
  let n = 0
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)))
    n++
    return n <= 3 ? ndjson({ c: [{ id: 'c' + n, name: 'read', args: `{"id":"x${n}"}` }], raw: [] }) : ndjson({ t: 'done' })
  }) as typeof fetch
  const steps: string[] = []
  const out = await complete('assist', 'S', 'go', undefined, undefined, { tools: [{ name: 'read', description: '', parameters: {}, run: a => `read ${a.id}`, label: a => `Reading ${a.id}` }], onStep: l => steps.push(l) })
  assert.equal(out, 'done')
  assert.equal(sent.length, 4)
  assert.deepEqual(steps, ['Reading x1', 'Reading x2', 'Reading x3'])
  assert.deepEqual(sent[3].messages.filter(m => m.role === 'tool').map(m => m.content), ['read x1', 'read x2', 'read x3'])
  assert.ok(sent[3].tools?.length, 'tools stay on offer: the model decides when it is done')
})

test('a model that cannot call functions is asked again with the context written out', async () => {
  const sent: { tools?: unknown[]; system: string }[] = []
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    const b = JSON.parse(String(init.body)); sent.push(b)
    return b.tools ? ndjson({ e: 'm can’t call functions', notools: true }) : ndjson({ t: 'ok' })
  }) as typeof fetch
  const out = await complete('assist', 'S', 'go', undefined, undefined, { tools: [{ name: 'read', description: '', parameters: {}, run: () => '' }], offline: () => 'THE CANON' })
  assert.equal(out, 'ok')
  assert.equal(sent.length, 2)
  assert.equal(sent[1].tools, undefined)
  assert.match(sent[1].system, /THE CANON/)
})
