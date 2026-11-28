import { useEffect, useRef, useState, type ReactNode } from 'react'
import { update, get, getState, isApplied, nameOf, showToast, undoRedo, type State, type Proposal } from '../store.ts'
import { complete } from '../ai.ts'
import { parseProposals, stripProposals } from '../prompts.ts'
import { useJob, JobStatus, Md, ProposedChanges, Spark, Icon } from '../ui.tsx'
import { assistantTools, newSession, type WriteSession } from '../tools.ts'

/** A persisted conversation (chat record): the log with its proposals, the streaming reply, and the composer. */
export function ChatPane({ s, chatId, system, offline, proposals, act, apply, placeholder, empty, persona, queued, onQueued, starters, autoFocus = true, footer, tools, above, after, route }: {
  s: State; chatId: string; system: (o: { tools: boolean; apply: boolean }) => string; proposals?: boolean
  /** The assistant can read and change the project with function calls. */ act?: boolean
  /** Its changes are made at once (one undo step per reply) instead of proposed. */ apply?: boolean
  /** The context written out, for a model that can't call functions. */ offline?: () => string
 placeholder: string; empty?: ReactNode; persona?: string; queued?: string; onQueued?: () => void; starters?: string[]; autoFocus?: boolean; footer?: ReactNode
  /** Extra controls in the composer, left of Send. */ tools?: ReactNode
  /** Shown above the composer (e.g. a Connect prompt). */ above?: ReactNode
  /** Shown after the last message (e.g. what an interview turned up). */ after?: ReactNode
  /** The screen the author is on, to say whether suggested text edits are visible there. */ route?: string
}) {
  const chat = get(s, chatId, 'chat')
  const job = useJob()
  const [draft, setDraft] = useState('')
  const [live, setLive] = useState('')
  const end = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const liveText = useRef('')
  // Follow the reply as it streams, unless the author has scrolled up to read.
  useEffect(() => {
    const el = scroller.current
    if (!el || el.scrollHeight - el.scrollTop - el.clientHeight < 120 || !live) end.current?.scrollIntoView({ block: 'end' })
  }, [chat?.messages.length, live])
  /** Ask for a reply to the conversation as it stands (after a new message, or again after a failure). */
  const reply = () => {
    const session: WriteSession = newSession(!!apply)
    liveText.current = ''
    const show = (t: string) => { liveText.current = t; setLive(proposals ? stripProposals(t) : t) }
    const save = (out: string, stopped = false) => {
      const text = (proposals ? stripProposals(out) : out).trim()
      const ps = [...(proposals ? parseProposals(getState(), out) : []), ...session.proposals]
      if (!text && !ps.length) return
      update<'chat'>(chatId, x => { x.messages.push({ role: 'assistant', text: text + (stopped ? (text ? '\n\n' : '') + '*(stopped)*' : ''), proposals: ps.length ? ps : undefined }) })
      if (session.apply && session.proposals.length) showToast(`The assistant made ${session.proposals.length === 1 ? '1 change' : `${session.proposals.length} changes`}`, false, { label: 'Undo', run: () => undoRedo(true) })
    }
    void job.run(persona ? `${persona} is thinking…` : 'Thinking…', async (sig, progress) => {
      const msgs = get(getState(), chatId, 'chat')!.messages
      try {
        const out = await complete('chat', system({ tools: !!act, apply: !!apply }), msgs.map(m => ({ role: m.role, content: m.text })), show, sig,
          act ? { tools: assistantTools(session), onStep: progress, offline } : undefined)
        save(out)
      } catch (e) {
        // Keep what arrived (and what was already changed) when the author stops it.
        if (sig.aborted) save(liveText.current, true)
        else if (session.proposals.length) save(liveText.current)
        throw e
      }
    }).finally(() => setLive(''))
  }
  const send = (text: string) => {
    if (!text.trim()) return
    if (job.busy) { setDraft(text); box.current?.focus(); return } // still answering: keep it in the box to send next
    update<'chat'>(chatId, x => { x.messages.push({ role: 'user', text }); x.at = new Date().toISOString(); if (x.messages.length === 1 && proposals) x.title = text.replace(/\s+/g, ' ').slice(0, 60) })
    setDraft('')
    reply()
  }
  // A failed reply can be asked for again without sending the message twice.
  const lastIsUser = chat?.messages[chat.messages.length - 1]?.role === 'user'
  useEffect(() => { if (queued) { onQueued?.(); send(queued) } }, [queued]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (autoFocus || !queued) box.current?.focus() }, [chatId]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!chat) return null
  const setProps = (i: number, ps: Proposal[]) => update<'chat'>(chatId, x => { x.messages[i].proposals = ps })
  const bubble = (text: string) => (persona ? <div className="msg persona">{text}</div> : <div className="msg"><Md text={text} /></div>)
  return (
    <div className="chatpane">
      <div className="as-scroll" ref={scroller}>
        <div className="chat">
          {!chat.messages.length && empty}
          {!chat.messages.length && starters && <div className="as-starters">{starters.map(t => <button key={t} className="chip" onClick={() => send(t)}>{t}</button>)}</div>}
          {chat.messages.map((m, i) => (
            <div key={i} className="stack" style={{ gap: 8 }}>
              {m.role === 'user' ? <div className="msg user">{m.text}</div> : m.text.trim() && bubble(m.text)}
              {m.proposals && m.proposals.length > 0 && <MessageChanges s={s} items={m.proposals} route={route} onChange={ps => setProps(i, ps)} />}
            </div>
          ))}
          {live && bubble(live)}
          {lastIsUser && !job.busy && !live && !job.err && <div className="row"><button className="btn sm" onClick={reply}><Icon name="refresh" size={13} />Get a reply</button></div>}
          {after}
          <div ref={end} />
        </div>
        <JobStatus job={job} />
      </div>
      <div className="as-comp">
        {above}
        <div className="as-box">
          <textarea ref={box} value={draft} placeholder={placeholder} aria-label="Message" autoFocus={autoFocus} onChange={e => setDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(draft) } }} />
          <div className="as-tools">{tools}<span className="grow" /><button className="btn pri sm" disabled={!draft.trim() || !!job.busy} onClick={() => send(draft)}>Send</button></div>
        </div>
        <div className="as-foot">{footer}<span className="grow" /><span>↵ send · ⇧↵ new line</span></div>
      </div>
    </div>
  )
}

/** What a reply proposes: text edits show in the editor as suggestions; changes to the canon as a list to apply. */
function MessageChanges({ s, items, route, onChange }: { s: State; items: Proposal[]; route?: string; onChange: (ps: Proposal[]) => void }) {
  const edits = items.filter(p => p.op === 'edit'), other = items.filter(p => p.op !== 'edit')
  const scenes = [...new Set(edits.map(p => p.id!).filter(id => s.recs[id]))]
  const open = edits.filter(p => !isApplied(s, p)).length
  const here = (route || '').split('/')[0] === 'scene' && scenes.includes(decodeURIComponent((route || '').split('/')[1] || ''))
  return <>
    {edits.length > 0 && <div className={'as-res' + (open ? '' : ' done')}>
      <Spark size={13} />
      <span className="grow"><b>{edits.length} suggested edit{edits.length === 1 ? '' : 's'}</b> in {scenes.map(id => nameOf(s, id)).join(', ') || 'a scene that is gone'}</span>
      {!open ? <span>Accepted</span> : here ? <span>Shown in the text</span> : scenes[0] && <a href={'#scene/' + scenes[0]}>Open the scene</a>}
    </div>}
    {other.length > 0 && <ProposedChanges s={s} items={other} title="Proposed changes to the canon" onChange={ps => onChange([...edits, ...ps])} />}
  </>
}
