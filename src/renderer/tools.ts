// Functions the assistant can call to read the canon for itself, beyond the digest its prompt starts with:
// a whole sheet with everything around it, a scene's full text, a research item, or a search across the project.
import { getState, get, list, nameOf, typeDef, scenesOf, flowOf, sceneRef, applyProposal, findPassage, txIn, uid, stories, entities, events, plainFacts, hrefOf,
  type State, type Proposal, type Kind } from './store.ts'
import { focusBlock, normalizeProposal, describe } from './prompts.ts'
import type { Tool, CompleteOptions } from './ai.ts'
import type { SettingsSection } from './ui.tsx'
// The shell's menu commands do the navigating, so this module needs no UI (and runs in tests).
const menu = (cmd: string) => { if (typeof dispatchEvent === 'function') dispatchEvent(new CustomEvent('canon:menu', { detail: cmd })) }
const go = (route: string) => menu('go:' + route), openSettings = (sec: SettingsSection) => menu('settings:' + sec)

const MAX = 24000
const cap = (t: string) => (t.length > MAX ? t.slice(0, MAX) + `\n… (${t.length - MAX} more characters not shown)` : t)
const str = (v: unknown) => (typeof v === 'string' ? v : '')
/** A record as stored, for exact field paths (big text fields shortened). */
const rawOf = (s: State, id: string) => {
  const r = s.recs[id]
  if (!r) return `Nothing with the id "${id}".`
  const short = (v: unknown): unknown => typeof v === 'string' && v.length > 1500 ? v.slice(0, 1500) + `… (${v.length} characters; read without raw for all of it)` : Array.isArray(v) ? v.map(short) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, short(x)])) : v
  const { snapshots: _s, ...rest } = r as Record<string, unknown>
  return JSON.stringify(short(rest), null, 1)
}

/** One record in full, as text. */
export function readRecord(s: State, id: string): string {
  const r = s.recs[id]
  if (!r) {
    // Models sometimes pass a name instead of an id.
    const byName = list(s, 'entity').find(e => e.name.toLowerCase() === id.toLowerCase() || e.aliases.some(a => a.toLowerCase() === id.toLowerCase()))
      || [...list(s, 'scene'), ...list(s, 'story'), ...list(s, 'research')].find(x => x.title.toLowerCase() === id.toLowerCase())
    return byName ? readRecord(s, byName.id) : `Nothing with the id "${id}". Use search to find the right id.`
  }
  switch (r.kind) {
    case 'scene': return cap(focusBlock(s, id).replace(/\n\nText \(opening\):[\s\S]*$/, '') + `\n\nFull text:\n${r.prose.trim() || '(not written yet)'}`)
    case 'section': {
      const scs = flowOf(s, r.story).filter(x => x.kind === 'scene' && (get(s, x.id, 'scene') && sceneIn(s, r.id, x.id)))
      return cap(focusBlock(s, id) + '\n\nScenes:\n' + scs.map(x => { const sc = get(s, x.id, 'scene')!; return `- ${sceneRef(s, sc)} ${sc.title} [${sc.id}]: ${sc.card}` }).join('\n'))
    }
    case 'research': return cap([`${r.title} [${r.id}] · ${r.type}${r.url ? ` · ${r.url}` : ''}`, r.about.length ? `About: ${r.about.map(a => `${nameOf(s, a)} [${a}]`).join(', ')}` : '',
      r.text.trim() && `Notes:\n${r.text.trim()}`, r.clip?.trim() && `Page text:\n${r.clip.trim()}`, r.file && !r.text.trim() && !r.clip ? '(a file; only its title is readable here)' : ''].filter(Boolean).join('\n\n'))
    case 'question': return [`${r.type} [${r.id}]: ${r.text}`, r.about.length ? `About: ${r.about.map(a => `${nameOf(s, a)} [${a}]`).join(', ')}` : '',
      ...r.options.map(o => `Option: ${o.title}: ${o.detail}`), r.answer ? `Decided: ${r.answer}` : 'Undecided', r.dismissed ? 'Dismissed' : ''].filter(Boolean).join('\n')
    case 'guide': return `${r.title} [${r.id}] · ${r.use} · scope ${r.scope}\n${r.text}`
    case 'project': return `${r.title}\nLogline: ${r.logline}\nThesis: ${r.thesis}\n\nBackground:\n${r.background}`
    case 'entity': case 'fact': case 'story': return cap(focusBlock(s, id))
    default: return `${nameOf(s, id) || id} [${id}]`
  }
}
const sceneIn = (s: State, sectionId: string, sceneId: string) => {
  // A section runs from its place in the flow until the next section of the same or a higher level.
  const sec = get(s, sectionId, 'section')!
  const flow = flowOf(s, sec.story)
  const i = flow.findIndex(x => x.id === sectionId)
  for (let j = i + 1; j < flow.length; j++) {
    const x = flow[j]
    if (x.kind === 'section') { const o = get(s, x.id, 'section'); if (o && (o.type === 'part' || sec.type === 'chapter')) return false }
    if (x.id === sceneId) return true
  }
  return false
}

/** Words in the project: names, cards, scene text, sheets, research, facts, questions. */
export function searchCanon(s: State, query: string, limit = 15): string {
  const q = query.toLowerCase().trim()
  if (!q) return 'Empty query.'
  const words = q.split(/\s+/).filter(Boolean)
  const hits: { score: number; line: string }[] = []
  const look = (id: string, kind: string, title: string, texts: string[]) => {
    const t = title.toLowerCase()
    const body = texts.join('\n')
    const lb = body.toLowerCase()
    if (!words.every(w => t.includes(w) || lb.includes(w))) return
    const at = lb.indexOf(words[0])
    const snip = at < 0 ? body.slice(0, 160) : (at > 60 ? '…' : '') + body.slice(Math.max(0, at - 60), at + 160) + '…'
    hits.push({ score: (t.includes(q) ? 10 : 0) + (lb.includes(q) ? 3 : 0), line: `- [${id}] ${kind} “${title}”: ${snip.replace(/\s+/g, ' ').trim()}` })
  }
  for (const e of list(s, 'entity')) look(e.id, typeDef(s, e.type).one, e.name, [e.aliases.join(', '), e.summary, ...Object.values(e.fields), e.notes])
  for (const st of list(s, 'story')) look(st.id, 'Story', st.title, [st.premise])
  for (const sec of list(s, 'section')) look(sec.id, sec.type === 'part' ? 'Part' : 'Chapter', sec.title, [sec.synopsis])
  for (const st of list(s, 'story')) for (const sc of scenesOf(s, st.id)) look(sc.id, `Scene ${sceneRef(s, sc)}`, sc.title, [sc.card, sc.wants, sc.mustLand.join('\n'), sc.prose])
  for (const f of list(s, 'fact')) look(f.id, f.at !== undefined ? 'Event' : 'Fact', f.text, [f.detail])
  for (const r of list(s, 'research')) look(r.id, 'Research', r.title, [r.text, str(r.clip)])
  for (const x of list(s, 'question')) look(x.id, 'Question', x.text, [x.answer])
  for (const g of list(s, 'guide')) look(g.id, 'Guide', g.title, [g.text])
  if (!hits.length) return `Nothing matches “${query}”.`
  return hits.sort((a, b) => b.score - a.score).slice(0, limit).map(h => h.line).join('\n') + (hits.length > limit ? `\n(${hits.length - limit} more; narrow the search)` : '')
}

export const canonTools = (): Tool[] => [
  {
    name: 'read',
    description: 'Read one record of the canon in full by its id (the [id] shown next to everything): a character or place sheet with its relations, knowledge, scenes and research; a scene with its card and full text; a story outline; an event or fact with who knows it; a research item; a question. Use it whenever the overview is not enough to be sure.',
    parameters: { type: 'object', properties: { id: { type: 'string', description: 'The record id, e.g. ent_ines, sc1, st_ledger, ev2, or "project" for the project settings' }, raw: { type: 'boolean', description: 'The record as stored (JSON), to see exact field paths before changing it' } }, required: ['id'] },
    run: a => a.raw ? rawOf(getState(), str(a.id)) : readRecord(getState(), str(a.id)),
    label: a => `Reading ${nameOf(getState(), str(a.id)) || 'the canon'}…`,
  },
  {
    name: 'search',
    description: 'Search the whole project (scene text, cards, sheets, research, facts, questions, guides) for words. Returns matching records with ids and a snippet; read one for the whole thing.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Words to find; every word must appear' } }, required: ['query'] },
    run: a => searchCanon(getState(), str(a.query)),
    label: a => `Searching for “${str(a.query)}”…`,
  },
]

// ---------------- writing: the assistant panel's tools ----------------

const KINDS: Kind[] = ['entity', 'fact', 'question', 'story', 'section', 'scene', 'guide', 'note', 'research']
/** What a reply has changed or proposed, so the panel can show it under the reply. */
export interface WriteSession { proposals: Proposal[]; group: string; apply: boolean }
export const newSession = (apply: boolean): WriteSession => ({ proposals: [], group: uid('g'), apply })

function listKind(s: State, kind: string, story?: string): string {
  const line = (id: string, extra = '') => `- [${id}] ${nameOf(s, id) || '(untitled)'}${extra}`
  switch (kind) {
    case 'entity': return entities(s).map(e => line(e.id, ` · ${typeDef(s, e.type).one}`)).join('\n')
    case 'story': return stories(s).map(x => line(x.id, ` · ${scenesOf(s, x.id).length} scenes`)).join('\n')
    case 'scene': case 'section': {
      const sts = story ? stories(s).filter(x => x.id === story) : stories(s)
      return sts.map(st => `${st.title} [${st.id}]:\n` + flowOf(s, st.id).filter(x => kind === 'scene' || x.kind === 'section')
        .map(x => x.kind === 'section' ? `  ${x.type === 'part' ? 'Part' : 'Chapter'}: ${x.title || 'Untitled'} [${x.id}]` : `  - [${x.id}] ${x.title || 'Untitled scene'} · ${x.status || 'todo'} · ${x.prose.trim() ? x.prose.trim().split(/\s+/).length + ' words' : 'no text'}`).join('\n')).join('\n\n')
    }
    case 'fact': return [...events(s), ...plainFacts(s)].map(f => line(f.id)).join('\n')
    case 'question': return list(s, 'question').map(q => line(q.id, ` · ${q.type}${q.answer ? ' · decided' : q.dismissed ? ' · dismissed' : ' · open'}`)).join('\n')
    case 'guide': return list(s, 'guide').map(g => line(g.id, ` · ${g.use} · ${g.scope}`)).join('\n')
    case 'note': return list(s, 'note').filter(n => !story || get(s, n.scene, 'scene')?.story === story).map(n => `- [${n.id}] on ${nameOf(s, n.scene)}${n.done ? ' (resolved)' : ''}: ${n.text.slice(0, 120)}`).join('\n')
    case 'research': return list(s, 'research').map(r => line(r.id, ` · ${r.type}${r.folder ? ` · in ${r.folder}` : ''}`)).join('\n')
    default: return `Unknown kind "${kind}". Kinds: ${KINDS.join(', ')}.`
  }
}

const listTool: Tool = {
      name: 'list', description: `List records of one kind with their ids: ${KINDS.join(', ')}. For scenes and sections, optionally one story (shows chapters, scene status and word counts).`,
      parameters: { type: 'object', properties: { kind: { type: 'string', enum: KINDS }, story: { type: 'string', description: 'A story id, for scenes, sections and notes' } }, required: ['kind'] },
      run: a => listKind(getState(), str(a.kind), str(a.story) || undefined) || 'None yet.',
      label: a => `Listing ${str(a.kind)}…`,
    }

const SCREENS: Record<string, string> = { home: 'home', world: 'world', timeline: 'timeline', knowledge: 'knowledge', questions: 'questions', research: 'research', find: 'find' }
const SETTINGS: SettingsSection[] = ['details', 'book', 'goals', 'guides', 'labels', 'types', 'assistant', 'export', 'backups', 'appearance']

/** Read, search, and change anything: the assistant's tools in its panel. Changes are proposals the author reviews, or (with `apply`) made at once as one undo step per reply. */
export function assistantTools(session: WriteSession): Tool[] {
  const commit = (p: Proposal, check: (s: State) => string | undefined): string => {
    const s = getState()
    const err = check(s)
    if (err) return 'Not done: ' + err
    const q = normalizeProposal(s, p)
    const d = describe(s, q)
    session.proposals.push(q)
    const newId = q.op === 'create' ? ` New id: ${q.newId}.` : ''
    if (!session.apply) return `Proposed (the author reviews it before anything changes): ${d.title}.${newId}`
    let ok: string | undefined
    txIn(session.group, 'Assistant: ' + (session.proposals.length === 1 ? d.title : `${session.proposals.length} changes`), () => { ok = applyProposal(q) })
    return ok ? `Done: ${d.title}.${newId}` : `Not done: ${d.title} could not be applied.`
  }
  const exists = (id: string) => (s: State) => (s.recs[id] ? undefined : `nothing has the id "${id}"; use search or list to find it.`)
  return [
    ...canonTools(),
    listTool,
    {
      name: 'update', description: 'Change fields of an existing record. `set` maps field paths to new values, e.g. {"summary": "…", "fields.wants": "…"} for an entity, {"card": "…", "status": "draft", "cast": ["ent_x"]} for a scene, {"knows.ent_ines": {"state": "knows", "from": "sc3"}} for a fact, {"answer": "…"} to decide a question, {"labels.blue": "Ines"} or {"types.character.fields": [...]} on "project". Read with raw:true first if unsure of a path. Replaces whole values; to append to text, send the old text plus the new.',
      parameters: { type: 'object', properties: { id: { type: 'string' }, set: { type: 'object', additionalProperties: true }, why: { type: 'string', description: 'One sentence for the author' } }, required: ['id', 'set'] },
      run: a => {
        const id = str(a.id), set = (a.set && typeof a.set === 'object' ? a.set : {}) as Record<string, unknown>
        return commit({ op: 'update', id, set, why: str(a.why) }, s => exists(id)(s) || (!Object.keys(set).length ? 'set is empty.' : Object.keys(set).some(k => /^(id|kind)$/.test(k.split('.')[0])) ? 'id and kind cannot change.' : id === 'project' || s.recs[id]?.kind !== 'scene' || !('prose' in set) ? undefined : 'change scene text with edit_text, so the author sees it as tracked changes.'))
      },
      label: a => `Changing ${nameOf(getState(), str(a.id)) || 'a record'}…`,
    },
    {
      name: 'create', description: 'Add a record. Kinds and their data: entity {type, name, summary, fields:{key: value}, aliases, relations:[{to, label}]}; fact {text, detail, event: true for something that happens at a point in time (it goes after the existing events), causes:[event ids], knows:{entity id: {state: knows|almost|believes|never, from, note}}}; question {type: question|hole|contradiction, text, about:[ids]}; story {title, premise, pov, form: prose|documents, beats:[…]}; section {story, type: chapter|part, title, synopsis} (goes after `after`, or at the end); scene {story, title, card, wants, beat, cast:[entity ids], links:{event id: on|felt}, status} (goes after `after`, or first); guide {use: style|rule|banned, scope: project|story:<id>|entity:<id>|type:<type>, title, text}; note {scene, text, quote: exact words from the scene} (a margin note); research {type: note, title, text, about:[ids]}.',
      parameters: { type: 'object', properties: { kind: { type: 'string', enum: KINDS }, data: { type: 'object', additionalProperties: true }, after: { type: 'string', description: 'For scenes and sections: the scene or heading id to put it after' }, why: { type: 'string' } }, required: ['kind', 'data'] },
      run: a => {
        const kind = str(a.kind) as Kind, data = { ...(a.data && typeof a.data === 'object' ? a.data as Record<string, unknown> : {}) }
        if (a.after) data.after = str(a.after)
        return commit({ op: 'create', kind, data, why: str(a.why) }, s => {
          if (!KINDS.includes(kind)) return `kind must be one of ${KINDS.join(', ')}.`
          if ((kind === 'scene' || kind === 'section') && !get(s, str(data.story), 'story')) return `${kind} needs "story": an existing story id.`
          if (kind === 'note' && !get(s, str(data.scene), 'scene')) return 'a note needs "scene": an existing scene id.'
          if (kind === 'entity' && !str(data.name).trim()) return 'an entity needs a name.'
        })
      },
      label: a => `Adding a ${str(a.kind) === 'fact' ? 'fact' : str(a.kind) === 'section' ? 'chapter' : str(a.kind)}…`,
    },
    {
      name: 'edit_text', description: 'Change a passage of a scene\'s text. `find` must be copied exactly from the scene (read it first) and long enough to occur once; `replace` is the new passage in the same format (one paragraph per line, *italics*). Keep each edit to a sentence or a few paragraphs; make several calls for several places. To write an empty scene, use find "" and the whole text as replace.',
      parameters: { type: 'object', properties: { scene: { type: 'string' }, find: { type: 'string' }, replace: { type: 'string' }, why: { type: 'string' } }, required: ['scene', 'find', 'replace'] },
      run: a => {
        const id = str(a.scene), find = str(a.find), replace = str(a.replace)
        const sc = get(getState(), id, 'scene')
        if (sc && !find && !sc.prose.trim()) return commit({ op: 'update', id, set: { prose: replace }, why: str(a.why) || 'First draft' }, () => undefined)
        return commit({ op: 'edit', id, find, replace, why: str(a.why), at: sc ? sc.prose.indexOf(find) : undefined }, s => {
          const x = get(s, id, 'scene')
          if (!x) return `no scene has the id "${id}".`
          if (!find) return 'find is empty; the scene already has text, so quote the passage to change.'
          const i = findPassage(x.prose, find)
          if (i < 0) return 'that passage is not in the scene. Read the scene and copy the words exactly.'
          if (x.prose.indexOf(find, i + 1) >= 0) return 'that passage occurs more than once; quote more of it so it is unique.'
        })
      },
      label: a => `Editing ${nameOf(getState(), str(a.scene)) || 'a scene'}…`,
    },
    {
      name: 'delete', description: 'Delete a record (a story takes its scenes and chapters with it; a scene its notes). Only when the author asks for it.',
      parameters: { type: 'object', properties: { id: { type: 'string' }, why: { type: 'string' } }, required: ['id'] },
      run: a => { const id = str(a.id); return commit({ op: 'delete', id, why: str(a.why) }, s => exists(id)(s) || (id === 'project' ? 'the project itself cannot be deleted.' : undefined)) },
      label: a => `Deleting ${nameOf(getState(), str(a.id)) || 'a record'}…`,
    },
    {
      name: 'open', description: `Show the author something: a record by id (opens its screen), a screen (${Object.keys(SCREENS).join(', ')}), or a Settings section as "settings:<${SETTINGS.join('|')}>". Use when they ask where something is or to go somewhere.`,
      parameters: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
      run: a => {
        const t = str(a.target), s = getState()
        if (t.startsWith('settings')) { const sec = (t.split(':')[1] || 'details') as SettingsSection; if (!SETTINGS.includes(sec)) return `No settings section "${sec}".`; openSettings(sec); return `Opened Settings › ${sec}.` }
        if (SCREENS[t]) { go(SCREENS[t]); return `Opened ${t}.` }
        const h = hrefOf(s, t)
        if (!h) return `Can't open "${t}".`
        go(h); return `Opened ${nameOf(s, t)}.`
      },
      label: () => 'Opening…',
    },
  ]
}

/** Options for a completion that can read the canon; `progress` shows what it is reading. */
export const withCanon = (progress?: (label: string) => void): CompleteOptions => ({ tools: [...canonTools(), listTool], onStep: progress })
