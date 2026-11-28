// AI calls: the renderer posts a request, we stream text deltas back as NDJSON lines {"t": "..."} or {"e": "error"}.
// With tools, a reply may end in {"c": [calls], "raw": [items]}: the renderer runs the calls against the canon and posts
// the conversation again with the results. This side stays stateless; `raw` carries provider items (ChatGPT's reasoning)
// that have to be sent back verbatim on the next round.
import { AuthStore } from './auth.ts'
import { ChatGPT, SIWC, explainPlanError } from './siwc.ts'

const BASE = { 'opencode-go': 'https://opencode.ai/zen/go/v1', openrouter: 'https://openrouter.ai/api/v1' } as const

export interface ToolCall { id: string; name: string; args: string }
/** A conversation turn. An assistant turn may carry tool calls; a "tool" turn is the result of one. */
export interface Turn { role: 'user' | 'assistant' | 'tool'; content: string; calls?: ToolCall[]; id?: string; raw?: unknown[] }
export interface ToolDef { name: string; description: string; parameters: object }
export interface AIRequest {
  provider: string; model: string; system?: string; prompt?: string
  /** ChatGPT reasoning effort */
  effort?: string
  /** A multi-turn conversation used instead of prompt. */
  messages?: Turn[]
  /** Functions the model may call to read more of the canon. */
  tools?: ToolDef[]
}
const turns = (r: AIRequest): Turn[] => (r.messages?.length ? r.messages : [{ role: 'user', content: r.prompt || '' }])

export class AI {
  private auth: AuthStore
  private chatgpt: ChatGPT
  private fetchImpl: typeof fetch
  constructor(auth: AuthStore, chatgpt: ChatGPT, fetchImpl: typeof fetch = fetch) { this.auth = auth; this.chatgpt = chatgpt; this.fetchImpl = fetchImpl }

  private async upstream(req: AIRequest, signal: AbortSignal, force = false): Promise<Response> {
    const h: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
    let url: string, body: unknown
    if (req.provider === 'chatgpt') {
      const c = await this.chatgpt.cred(force)
      url = SIWC.resource + '/responses'
      h.Authorization = 'Bearer ' + c.access
      // SIWC requires store:false + stream:true; system-role input items are rejected, so use instructions.
      const tools = req.tools?.length ? req.tools : undefined
      body = {
        model: req.model, instructions: req.system || '', stream: true, store: false,
        input: turns(req).flatMap(responsesItems),
        ...(req.effort ? { reasoning: { effort: req.effort } } : {}),
        // Without storage, reasoning only survives a tool round trip as encrypted content we send back.
        ...(tools ? { tools: tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false })), include: ['reasoning.encrypted_content'] } : {}),
      }
    } else if (req.provider === 'opencode-go' || req.provider === 'openrouter') {
      const c = this.auth.get(req.provider)
      if (!c?.key) throw new Error(`No key for ${req.provider} (Settings → AI)`)
      url = BASE[req.provider] + '/chat/completions'
      if (req.provider === 'openrouter') h['X-Title'] = 'Canon'
      h.Authorization = 'Bearer ' + c.key
      body = {
        model: req.model, stream: true, messages: [...(req.system ? [{ role: 'system', content: req.system }] : []), ...turns(req).map(chatMessage)],
        ...(req.tools?.length ? { tools: req.tools.map(t => ({ type: 'function', function: t })) } : {}),
      }
    } else throw new Error(`unknown provider "${req.provider}"`)
    return this.fetchImpl(url, { method: 'POST', headers: h, body: JSON.stringify(body), signal })
  }

  /** Start a completion; the returned stream ends with the reply. Cancelling the stream aborts the upstream request. */
  stream(req: AIRequest): ReadableStream<Uint8Array> {
    const ctl = new AbortController()
    const enc = new TextEncoder()
    return new ReadableStream({
      start: async out => {
        const line = (o: object) => { try { out.enqueue(enc.encode(JSON.stringify(o) + '\n')) } catch { /* cancelled */ } }
        try {
          let r = await this.upstream(req, ctl.signal)
          if (r.status === 401 && req.provider === 'chatgpt') { await r.body?.cancel(); r = await this.upstream(req, ctl.signal, true) } // refresh once and retry
          // A model that can't call functions: say so, and the renderer asks again with the context written into the prompt.
          if (req.tools?.length && [400, 404, 422].includes(r.status)) {
            const t = await r.text()
            if (/tool|function/i.test(t)) { line({ e: `${req.model} can't call functions`, notools: true }); try { out.close() } catch { /* cancelled */ } return }
            r = new Response(t, { status: r.status, statusText: r.statusText })
          }
          if (!r.ok) {
            const t = (await r.text()).slice(0, 4096).trim()
            let msg = t
            try { const e = JSON.parse(t).error; if (e) msg = explainPlanError(e.code, e.message) } catch { /* not JSON */ }
            throw new Error(`${r.status} ${r.statusText}: ${msg}`)
          }
          const end = await readSSE(r.body!, req.provider === 'chatgpt', t => line({ t }))
          if (end.calls.length) line({ c: end.calls, raw: end.raw })
        } catch (e) {
          if (!ctl.signal.aborted) line({ e: e instanceof Error ? e.message : String(e) })
        }
        try { out.close() } catch { /* cancelled */ }
      },
      cancel: () => ctl.abort(),
    })
  }

  /** Model ids for a provider, for the picker. */
  async models(provider: string): Promise<string[]> {
    let url: string
    const h: Record<string, string> = {}
    if (provider === 'chatgpt') {
      h.Authorization = 'Bearer ' + (await this.chatgpt.cred()).access
      url = SIWC.resource + '/models'
    } else if (provider === 'opencode-go' || provider === 'openrouter') {
      url = BASE[provider] + '/models'
      const k = this.auth.get(provider)?.key
      if (k) h.Authorization = 'Bearer ' + k
    } else throw new Error('unknown provider')
    const r = await this.fetchImpl(url, { headers: h })
    if (!r.ok) throw new Error('model list: ' + r.status)
    // ChatGPT plan: {models:[{slug, visibility}]}, keep visibility=="list"; OpenAI-compatible: {data:[{id}]}
    const out = await r.json() as { models?: { slug: string; visibility: string }[]; data?: { id: string }[] }
    return [...(out.models || []).filter(m => m.visibility === 'list').map(m => m.slug), ...(out.data || []).map(m => m.id)]
  }
}

/** One turn as Responses-API input items. */
function responsesItems(t: Turn): unknown[] {
  if (t.role === 'tool') return [{ type: 'function_call_output', call_id: t.id, output: t.content }]
  const text = t.content ? [{ type: 'message', role: t.role, content: [{ type: t.role === 'assistant' ? 'output_text' : 'input_text', text: t.content }] }] : []
  if (t.role !== 'assistant' || !t.calls?.length) return text.length ? text : [{ type: 'message', role: t.role, content: [{ type: 'input_text', text: '' }] }]
  // `raw` holds the reasoning and call items exactly as the model sent them; replay those when we have them.
  if (t.raw?.length) return [...text, ...t.raw]
  return [...text, ...t.calls.map(c => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: c.args }))]
}
/** One turn as a Chat Completions message. */
function chatMessage(t: Turn): object {
  if (t.role === 'tool') return { role: 'tool', tool_call_id: t.id, content: t.content }
  if (t.role === 'assistant' && t.calls?.length) return { role: 'assistant', content: t.content || null, tool_calls: t.calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) }
  return { role: t.role, content: t.content }
}

/** Parse Responses-API events or Chat Completions chunks and emit text deltas. Returns the tool calls the reply ended with, if any. */
export async function readSSE(body: ReadableStream<Uint8Array>, responses: boolean, emit: (t: string) => void): Promise<{ calls: ToolCall[]; raw: unknown[] }> {
  const reader = body.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>).getReader()
  const calls: ToolCall[] = [], raw: unknown[] = []
  const partial: { id: string; name: string; args: string }[] = [] // chat completions stream calls in pieces, by index
  const done = () => ({ calls: responses ? calls : partial.filter(Boolean).map((c, i) => ({ id: c.id || `call_${i}`, name: c.name, args: c.args || '{}' })), raw })
  let buf = ''
  for (;;) {
    const { value, done: end } = await reader.read()
    if (end) break
    buf += value
    const lines = buf.split('\n')
    buf = lines.pop()!
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') return done()
      let ev: any // eslint-disable-line @typescript-eslint/no-explicit-any
      try { ev = JSON.parse(data) } catch { continue }
      if (responses) {
        switch (ev.type) {
          case 'response.output_text.delta': emit(ev.delta); break
          case 'response.output_item.done': {
            const it = ev.item
            if (it?.type === 'function_call') { calls.push({ id: it.call_id, name: it.name, args: it.arguments || '{}' }); raw.push({ type: 'function_call', call_id: it.call_id, name: it.name, arguments: it.arguments || '{}' }) }
            else if (it?.type === 'reasoning' && it.encrypted_content) raw.push({ type: 'reasoning', summary: it.summary || [], encrypted_content: it.encrypted_content })
            break
          }
          case 'response.completed': await reader.cancel(); return done()
          case 'response.failed': case 'error': throw new Error('model error: ' + (ev.response?.error ? explainPlanError(ev.response.error.code, ev.response.error.message) : ev.message))
          case 'response.incomplete': throw new Error(`the model stopped early (${ev.response?.incomplete_details?.reason || 'unknown reason'})`)
        }
        continue
      }
      if (ev.error) throw new Error('model error: ' + ev.error.message)
      const d = ev.choices?.[0]?.delta
      if (d?.content) emit(d.content)
      for (const tc of d?.tool_calls || []) {
        const c = partial[tc.index ?? 0] ||= { id: '', name: '', args: '' }
        if (tc.id) c.id = tc.id
        if (tc.function?.name) c.name += tc.function.name
        if (tc.function?.arguments) c.args += tc.function.arguments
      }
    }
  }
  return done()
}
