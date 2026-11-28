import { useSyncExternalStore } from 'react'

export type Provider = 'chatgpt' | 'opencode-go' | 'openrouter'
export type Job = 'build' | 'check' | 'assist' | 'chat'
export interface JobModel { provider: Provider; model: string; effort?: string }
/** One default model for everything; a job with no model of its own uses it. */
export interface Settings { default: JobModel; jobs: Partial<Record<Job, JobModel>> }

export const PROVIDERS: { id: Provider; name: string }[] = [{ id: 'chatgpt', name: 'ChatGPT' }, { id: 'openrouter', name: 'OpenRouter' }, { id: 'opencode-go', name: 'OpenCode Go' }]
export const providerName = (p: Provider) => PROVIDERS.find(x => x.id === p)?.name || p

export const JOBS: { id: Job; label: string; hint: string }[] = [
  { id: 'build', label: 'Drafting prose', hint: 'Draft from card, rewrites. Worth your best model.' },
  { id: 'check', label: 'Feedback and checks', hint: 'Get feedback, check continuity, find problems' },
  { id: 'assist', label: 'Quick help', hint: 'Fill cards and fields, suggest answers and scenes' },
  { id: 'chat', label: 'Conversations and interviews', hint: 'The assistant panel' },
]

// ---------------- settings and connection state (shared, so every Assist button knows) ----------------

interface AIState { settings: Settings; status: Partial<Record<Provider, boolean>>; known: boolean }
let ai: AIState = { settings: { default: { provider: 'chatgpt', model: '', effort: 'medium' }, jobs: {} }, status: {}, known: false }
const subs = new Set<() => void>()
const setAI = (p: Partial<AIState>) => { ai = { ...ai, ...p }; subs.forEach(f => f()) }
export const useAI = () => useSyncExternalStore(f => (subs.add(f), () => subs.delete(f)), () => ai)
export const getAI = () => ai

const same = (a?: JobModel, b?: JobModel) => !!a && !!b && a.provider === b.provider && a.model === b.model && (a.effort || '') === (b.effort || '')

export async function loadSettings(): Promise<Settings> {
  const s = await (await fetch('/api/settings')).json() as Partial<Settings> & { jobs?: Partial<Record<Job, JobModel>> }
  const jobs: Partial<Record<Job, JobModel>> = { ...(s.jobs || {}) }
  // Older settings had one model per job and no default: the first one chosen becomes the default.
  let def = s.default
  if (!def?.model) def = (['build', 'chat', 'assist', 'check'] as Job[]).map(j => jobs[j]).find(m => m?.model) || ai.settings.default
  for (const j of Object.keys(jobs) as Job[]) if (!jobs[j]?.model || same(jobs[j], def)) delete jobs[j]
  setAI({ settings: { default: def, jobs } })
  return ai.settings
}
export async function saveSettings(s: Settings) {
  setAI({ settings: s })
  await fetch('/api/settings', { method: 'PUT', body: JSON.stringify(s) })
}
export async function refreshStatus() {
  try { setAI({ status: await (await fetch('/api/auth/status')).json(), known: true }) } catch { /* offline: keep what we knew */ }
}
if (typeof window !== 'undefined') {
  loadSettings().catch(() => {}); refreshStatus()
  addEventListener('canon:notify', () => { refreshStatus() }) // a browser sign-in finished
}

/** The model a job uses: its own if it has one and the provider is connected, else the default. */
export function modelFor(job: Job, st: AIState = ai): JobModel {
  const own = st.settings.jobs[job]
  if (own?.model && (!st.known || st.status[own.provider])) return own
  return st.settings.default
}
/** Whether a job's own model can't be used right now, so it falls back to the default. */
export const fallsBack = (job: Job, st: AIState = ai) => { const own = st.settings.jobs[job]; return !!own?.model && st.known && !st.status[own.provider] }
/** Whether the assistant can do anything: a model is chosen and its provider is connected. */
export function aiReady(st: AIState = ai, job: Job = 'assist') {
  const m = modelFor(job, st)
  return !!m.model && (!st.known || !!st.status[m.provider])
}
export const anyConnected = (st: AIState = ai) => Object.values(st.status).some(Boolean)

export interface Turn { role: 'user' | 'assistant'; content: string }
/** A function the model may call; `run` answers it from the canon (synchronously: the state is in memory). */
export interface Tool { name: string; description: string; parameters: object; run: (args: Record<string, unknown>) => string; label?: (args: Record<string, unknown>) => string }
interface Call { id: string; name: string; args: string }
type Wire = { role: 'user' | 'assistant' | 'tool'; content: string; calls?: Call[]; id?: string; raw?: unknown[] }
export interface CompleteOptions {
  /** Functions the model may call before it answers. */
  tools?: Tool[]
  /** Says what the model is doing between answers ("Reading Ines Calder…"). */
  onStep?: (label: string) => void
  /** Added to the system prompt when the tools are offered: how to use them. */
  toolHint?: string
  /** For a model that can't call functions: the context it would have read, added to the system prompt instead. */
  offline?: () => string
}
class NoTools extends Error {}
async function stream(job: Job, system: string, messages: Wire[], tools: Tool[] | undefined, onText: ((t: string) => void) | undefined, signal?: AbortSignal) {
  const m = modelFor(job)
  if (!m?.model) throw new Error(anyConnected() ? 'No model chosen. Pick one in Settings › Assistant.' : 'No assistant connected. Connect one in Settings › Assistant.')
  const r = await fetch('/api/ai', {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: m.provider, model: m.model, effort: m.provider === 'chatgpt' ? m.effort : undefined, system, messages,
      tools: tools?.map(t => ({ name: t.name, description: t.description, parameters: t.parameters })),
    }),
  })
  if (!r.ok || !r.body) throw new Error(await r.text())
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  let buf = '', full = '', calls: Call[] = [], raw: unknown[] = []
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += value
    const lines = buf.split('\n')
    buf = lines.pop()!
    for (const line of lines) {
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.e) throw msg.notools ? new NoTools(msg.e) : new Error(msg.e)
      if (msg.c) { calls = msg.c; raw = msg.raw || []; continue }
      full += msg.t
      onText?.(full)
    }
  }
  return { text: full, calls, raw }
}

/** Stream a completion. `input` is a prompt or a conversation. Calls onText with the accumulated text.
 * With tools, the model calls them as many times as it decides to (reading, changing), and its answer is the reply that calls none. Stop (the signal) ends it. */
export async function complete(job: Job, system: string, input: string | Turn[], onText?: (full: string) => void, signal?: AbortSignal, opts: CompleteOptions = {}): Promise<string> {
  let tools = opts.tools?.length ? opts.tools : undefined
  const base = system
  if (tools && opts.toolHint) system += '\n\n' + opts.toolHint
  const messages: Wire[] = typeof input === 'string' ? [{ role: 'user', content: input }] : input.map(t => ({ role: t.role, content: t.content }))
  for (;;) {
    let out: Awaited<ReturnType<typeof stream>>
    try { out = await stream(job, system, messages, tools, onText, signal) } catch (e) {
      if (!(e instanceof NoTools) || !tools) throw e
      // This model can't look things up: give it the context up front and ask again.
      tools = undefined
      system = base + (opts.offline ? '\n\n' + opts.offline() : '')
      continue
    }
    if (!out.calls.length || !tools) return out.text
    messages.push({ role: 'assistant', content: out.text, calls: out.calls, raw: out.raw })
    for (const c of out.calls) {
      const tool = tools.find(t => t.name === c.name)
      let args: Record<string, unknown> = {}
      try { args = JSON.parse(c.args || '{}') } catch { /* answered below */ }
      if (tool?.label) opts.onStep?.(tool.label(args))
      let result: string
      try { result = tool ? tool.run(args) : `No function named "${c.name}".` } catch (e) { result = 'Error: ' + (e instanceof Error ? e.message : String(e)) }
      messages.push({ role: 'tool', id: c.id, content: result })
    }
    onText?.('')
  }
}

/** Pull the first JSON array/object out of a model reply (models like to wrap it in prose or fences). */
export function parseJSON<T>(text: string): T {
  const start = text.search(/[[{]/)
  const end = Math.max(text.lastIndexOf(']'), text.lastIndexOf('}'))
  if (start < 0 || end < start) throw new Error('The model did not return JSON:\n' + text.slice(0, 400))
  return JSON.parse(text.slice(start, end + 1))
}

export async function completeJSON<T>(job: Job, p: { system: string; prompt: string; offline?: () => string }, signal?: AbortSignal, opts?: CompleteOptions): Promise<T> {
  return parseJSON<T>(await complete(job, p.system, p.prompt, undefined, signal, { offline: p.offline, ...opts }))
}

export async function sha256(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16)
}
