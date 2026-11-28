import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { load, getState, get, flush, findPassage, applyProposal, tx, isApplied, type Proposal } from './store.ts'
import { sampleRecords } from './sample.ts'
import { readRecord, searchCanon, assistantTools, newSession } from './tools.ts'
import { focusBlock, fillGaps, questionOptions, suggestScenes } from './prompts.ts'

// The store loads from and saves to the API; answer it from memory.
before(async () => {
  const rows = sampleRecords().map(r => ({ ...r, updated: 1 }))
  globalThis.fetch = (async (url: string, init?: RequestInit) => (init?.method === 'POST' ? new Response(null, { status: 204 }) : new Response(JSON.stringify(rows)))) as typeof fetch
  await load()
})
const run = (tools: ReturnType<typeof assistantTools>, name: string, args: Record<string, unknown>) => tools.find(t => t.name === name)!.run(args)

test('a focus block carries the sheet and what surrounds it', () => {
  const s = getState()
  const f = focusBlock(s, 'ent_ines')
  assert.match(f, /Ines Calder/)
  assert.match(f, /Appears in these scenes:[\s\S]*The office at night/, 'the scenes she is in, with their cards')
  assert.match(f, /What they know:/)
  assert.match(f, /What Ines remembers of Merrow/, 'research about her')
  assert.match(f, /Tomas Reyne/, 'the people around her')
})

test('suggestion prompts name the task and its subject, and leave the canon for the model to look up', () => {
  const s = getState()
  const p = fillGaps(s, get(s, 'ent_tomas', 'entity')!, 'needs', ['He needs to forgive his father'])
  assert.match(p.prompt, /\[ent_tomas\]/)
  assert.match(p.prompt, /Already suggested[\s\S]*forgive his father/)
  assert.doesNotMatch(p.prompt + p.system, /Close third person/, 'no guides or sheets written into the prompt')
  assert.match(p.system, /functions to read any record/)
  const off = p.offline!()
  assert.match(off, /How the author wants it written[\s\S]*Close third person/, 'a model without functions gets the context written out')
  assert.match(off, /Appears in these scenes/)
  const q = questionOptions(s, get(s, 'q1', 'question')!)
  assert.match(q.prompt, /\[ent_delphine\]/)
  assert.match(q.prompt, /Already suggested[\s\S]*She’s lying/, 'asking for more answers avoids the ones there')
  assert.match(suggestScenes(s, get(s, 'st_ledger', 'story')!).prompt, /\[st_ledger\]/)
})

test('read and search find things by id, by name, and by words in the text', () => {
  const s = getState()
  assert.match(readRecord(s, 'sc1'), /Full text:\n[\s\S]*Tomas said from the doorway/)
  assert.match(readRecord(s, 'Ines Calder'), /\[ent_ines\]/, 'a name works as well as an id')
  assert.match(readRecord(s, 'nope'), /Nothing with the id/)
  assert.match(searchCanon(s, 'bell buoy'), /\[rs_bell\]/)
  assert.match(searchCanon(s, 'doorway'), /\[sc1\] Scene/)
})

test('in review mode, write tools propose and change nothing; bad calls explain themselves', () => {
  const session = newSession(false)
  const tools = assistantTools(session)
  const before = getState().recs
  assert.match(run(tools, 'update', { id: 'ent_tomas', set: { 'fields.needs': 'To be forgiven' } }), /^Proposed/)
  assert.match(run(tools, 'create', { kind: 'scene', data: { story: 'st_ledger', title: 'Low water', card: 'x' }, after: 'sc2' }), /New id: scene_/)
  assert.match(run(tools, 'edit_text', { scene: 'sc1', find: 'from the doorway', replace: 'from the door' }), /^Proposed/)
  assert.match(run(tools, 'edit_text', { scene: 'sc1', find: 'not in the scene at all', replace: 'x' }), /^Not done: that passage is not in the scene/)
  assert.match(run(tools, 'update', { id: 'sc1', set: { prose: 'x' } }), /edit_text/)
  assert.match(run(tools, 'create', { kind: 'scene', data: { story: 'gone' } }), /needs "story"/)
  assert.match(run(tools, 'delete', { id: 'project' }), /cannot be deleted/)
  assert.equal(getState().recs, before, 'nothing changed')
  assert.equal(session.proposals.length, 3)
  const scene = session.proposals[1]
  const order = (id: string) => get(getState(), id, 'scene')!.order
  assert.ok((scene.data!.order as number) > order('sc2') && (scene.data!.order as number) < order('sc3'), 'placed after sc2')
})

test('in direct mode, write tools change the canon as one undo group', async () => {
  const session = newSession(true)
  const tools = assistantTools(session)
  assert.match(run(tools, 'update', { id: 'ent_light', set: { summary: 'Still lit.' } }), /^Done/)
  assert.match(run(tools, 'create', { kind: 'question', data: { type: 'question', text: 'Who paints it?', about: ['ent_light'] } }), /^Done/)
  assert.equal(get(getState(), 'ent_light', 'entity')!.summary, 'Still lit.')
  const qid = session.proposals[1].newId!
  assert.equal(get(getState(), qid, 'question')!.text, 'Who paints it?')
  assert.match(run(tools, 'delete', { id: qid }), /^Done/)
  assert.equal(get(getState(), qid, 'question'), undefined)
  assert.ok(isApplied(getState(), session.proposals[0]) && isApplied(getState(), session.proposals[2]), "the update and the delete show as done")
  await flush()
})

test('a text edit lands where it was chosen when the phrase occurs twice', async () => {
  const prose = 'She said no. Then she said no.'
  assert.equal(findPassage(prose, 'said no.', 21), 22)
  assert.equal(findPassage(prose, 'said no.', 4), 4)
  assert.equal(findPassage(prose, 'said no.'), 4)
  tx('t', () => applyProposal({ op: 'update', id: 'sc5', set: { prose } }), false)
  const p: Proposal = { op: 'edit', id: 'sc5', find: 'said no.', replace: 'said yes.', at: 22 }
  tx('t', () => applyProposal(p), false)
  assert.equal(get(getState(), 'sc5', 'scene')!.prose, 'She said no. Then she said yes.')
  await flush()
})
