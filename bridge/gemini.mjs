/**
 * The free engine: Google Gemini, through your own free API key. Set
 * JARVIS_ENGINE=gemini and GEMINI_API_KEY in .env.local to use it; leave
 * JARVIS_ENGINE unset (or claude) for your Claude Code subscription.
 *
 * With Claude, the Claude Agent SDK runs the conversation: it sends the
 * question, the model asks for tools, the SDK runs them and sends the results
 * back, round and round until there is an answer. Gemini has no such SDK, so
 * this file is that loop.
 *
 * It is written to slot in exactly where the SDK's query() was. It takes the
 * same input (an async stream of the user's questions, and the same options:
 * system prompt, MCP servers, working folder) and yields the same kinds of
 * messages the bridge already reads — a 'system' init, 'stream_event' text
 * deltas and tool starts, 'user' tool results, and one 'result' per turn — so
 * the screen, the tool badges, interrupting and errors all work unchanged.
 *
 * The tools are the very same ones Claude gets. JARVIS's own (apps, windows,
 * memory, reminders, the screen, panels) are read out of the in-process MCP
 * servers and called directly; files, the shell and the web come from
 * gemini-tools.mjs, under the same safety policy as Claude Code's own.
 *
 * Uses the long-standing generateContent REST API, streamed (alt=sse).
 */

import { z } from 'zod'
import { geminiBuiltins, runBuiltin } from './gemini-tools.mjs'

// Overridable only so the tests can stand in a pretend Google.
const api = () => process.env.JARVIS_GEMINI_API || 'https://generativelanguage.googleapis.com/v1beta'

/** What a person should hear when something goes wrong, by cause. */
export function explainFailure(status, message = '') {
  const m = String(message)
  if (status === 0) return 'I could not reach Google. Is this PC online?'
  if ((status === 400 || status === 401 || status === 403) && /api key|api_key|credentials/i.test(m)) {
    return 'Your Gemini API key was not accepted. Check the GEMINI_API_KEY line in my .env.local file.'
  }
  if (status === 429) {
    return (
      'The free Gemini allowance is used up for now. Google limits free use per minute and per day. ' +
      'Wait a minute and try again, or set JARVIS_ENGINE to claude in my .env.local file to use your Claude subscription.'
    )
  }
  if (status === 403) {
    return 'Google would not accept requests from this key. The free Gemini tier is not offered in every country.'
  }
  if (status === 404) return 'That Gemini model is not available to this key. Change JARVIS_GEMINI_MODEL in my .env.local file.'
  if (status >= 500) return "Google's Gemini service is busy. Please try again in a moment."
  return `Google answered with an error: ${m.slice(0, 160) || status}.`
}

/** A tool's input schema as plain JSON Schema, for Gemini. */
function jsonSchema(schema) {
  if (!schema) return { type: 'object', properties: {} }
  let out
  try {
    out = z.toJSONSchema(schema)
  } catch {
    return { type: 'object', properties: {} }
  }
  delete out.$schema
  return out
}

/**
 * Every tool, under the name Gemini will call it by. JARVIS's own tools keep
 * their own names (open_app, set_reminder…), which is what the instructions
 * call them; a clash between two servers is settled by prefixing the server.
 */
export function collectTools(mcpServers, builtins) {
  const tools = new Map()
  const owners = new Map()
  for (const [key, server] of Object.entries(mcpServers ?? {})) {
    const registered = server?.type === 'sdk' ? server.instance?._registeredTools : null
    if (!registered) continue // servers from a Claude config are Claude-only
    for (const [name, def] of Object.entries(registered)) {
      if (def?.enabled === false) continue
      owners.set(name, (owners.get(name) ?? 0) + 1)
      tools.set(`${key}__${name}`, { kind: 'mcp', key, name, def })
    }
  }
  const out = new Map()
  for (const [full, t] of tools) {
    const call = (owners.get(t.name) > 1 ? full : t.name).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64)
    out.set(call, { ...t, badge: `mcp__${t.key}__${t.name}` })
  }
  for (const b of builtins) out.set(b.name, { kind: 'builtin', tool: b, badge: b.guard })
  return out
}

function declarations(tools) {
  const list = []
  for (const [name, t] of tools) {
    if (t.kind === 'mcp') {
      list.push({ name, description: t.def.description ?? name, parametersJsonSchema: jsonSchema(t.def.inputSchema) })
    } else {
      list.push({ name, description: t.tool.description, parametersJsonSchema: t.tool.parameters })
    }
  }
  return list
}

/** Run one tool call. Returns { isError, text, images }. */
async function runTool(entry, args, ctx) {
  if (!entry) return { isError: true, text: 'There is no tool by that name.', images: [] }
  if (entry.kind === 'builtin') return { ...(await runBuiltin(entry.tool, args, ctx)), images: [] }
  const schema = entry.def.inputSchema
  let input = args ?? {}
  if (schema) {
    const parsed = z.safeParse(schema, input)
    if (!parsed.success) {
      return { isError: true, text: `The arguments were not right: ${parsed.error.message.slice(0, 400)}`, images: [] }
    }
    input = parsed.data
  }
  let result
  try {
    result = await Promise.race([
      entry.def.handler(input, {}),
      new Promise((_, no) => setTimeout(() => no(new Error('it took longer than five minutes')), 5 * 60_000)),
    ])
  } catch (err) {
    return { isError: true, text: `It failed: ${String(err?.message ?? err).slice(0, 400)}`, images: [] }
  }
  const text = []
  const images = []
  for (const c of result?.content ?? []) {
    if (c?.type === 'text') text.push(c.text)
    else if (c?.type === 'image' && c.data) images.push({ mimeType: c.mimeType ?? 'image/png', data: c.data })
  }
  return { isError: result?.isError === true, text: text.join('\n') || (images.length ? 'See the picture.' : 'Done.'), images }
}

/** Old pictures are dropped from the history: they are large, and stale. */
function forgetOldImages(contents) {
  for (const c of contents) {
    if (!Array.isArray(c.parts)) continue
    c.parts = c.parts.map((p) => (p.inlineData ? { text: '[an earlier picture, no longer shown]' } : p))
  }
}

/** Keep the history to a manageable size, cutting only at a question. */
function trim(contents, keep = 60) {
  if (contents.length <= keep) return
  for (let i = contents.length - keep; i < contents.length; i++) {
    const c = contents[i]
    if (c.role === 'user' && c.parts?.some((p) => typeof p.text === 'string') && !c.parts.some((p) => p.functionResponse)) {
      contents.splice(0, i)
      return
    }
  }
}

/** One streamed request. Yields text deltas; returns { parts, error }. */
async function* streamOnce({ apiKey, model, body, signal }) {
  let res
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(`${api()}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
        signal,
      })
    } catch (err) {
      if (signal.aborted) return { aborted: true }
      return { error: explainFailure(0, err?.message) }
    }
    // One retry for a hiccup on Google's side; never for anything else.
    if (res.status >= 500 && attempt === 0) {
      await new Promise((r) => setTimeout(r, 1500))
      continue
    }
    break
  }
  if (!res.ok) {
    let message = ''
    try {
      message = (await res.json())?.error?.message ?? ''
    } catch {
      /* no body */
    }
    console.warn(`[jarvis] gemini ${res.status}: ${message}`)
    return { error: explainFailure(res.status, message) }
  }

  const parts = []
  let blocked = ''
  let finish = ''
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for await (const chunk of res.body) {
      buffer += decoder.decode(chunk, { stream: true })
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim()
        buffer = buffer.slice(nl + 1)
        if (!line.startsWith('data:')) continue
        let data
        try {
          data = JSON.parse(line.slice(5))
        } catch {
          continue
        }
        if (data.promptFeedback?.blockReason) blocked = data.promptFeedback.blockReason
        const cand = data.candidates?.[0]
        if (cand?.finishReason) finish = cand.finishReason
        for (const part of cand?.content?.parts ?? []) {
          parts.push(part)
          if (typeof part.text === 'string' && part.text && !part.thought) yield part.text
        }
      }
    }
  } catch (err) {
    if (signal.aborted) return { aborted: true }
    return { error: explainFailure(0, err?.message) }
  }
  if (!parts.length) {
    if (blocked || /SAFETY|PROHIBITED|BLOCKLIST|SPII/i.test(finish)) {
      return { error: "Google's safety filter would not let me answer that." }
    }
    return { error: 'Gemini sent back an empty answer. Please ask again.' }
  }
  return { parts }
}

/**
 * The query() stand-in. Returns an async iterable of SDK-shaped messages, with
 * interrupt() and close() like the SDK's.
 */
export function geminiQuery({ prompt, options, apiKey, model, allowWrites, roots }) {
  const cwd = options.cwd
  const tools = collectTools(options.mcpServers, geminiBuiltins({ allowWrites }))
  const decls = declarations(tools)
  const maxTurns = options.maxTurns ?? 60
  const contents = []
  let controller = null
  let closed = false
  let seq = 0

  const ctx = { allowWrites, cwd, roots }

  async function* turn(text) {
    const snapshot = contents.length
    forgetOldImages(contents)
    trim(contents)
    const start = contents.length
    contents.push({ role: 'user', parts: [{ text }] })
    controller = new AbortController()
    const signal = controller.signal
    const undo = () => contents.splice(Math.min(start, snapshot), contents.length)

    for (let step = 0; step < maxTurns; step++) {
      const body = {
        systemInstruction: { parts: [{ text: options.systemPrompt ?? '' }] },
        contents,
        ...(decls.length ? { tools: [{ functionDeclarations: decls }] } : {}),
      }
      const stream = streamOnce({ apiKey, model, body, signal })
      let out
      for (;;) {
        const next = await stream.next()
        if (next.done) {
          out = next.value
          break
        }
        yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: next.value } } }
      }
      if (out.aborted || signal.aborted) {
        undo()
        yield { type: 'result', subtype: 'error_during_execution' }
        return
      }
      if (out.error) {
        undo()
        yield { type: 'result', subtype: 'error_engine', message: out.error }
        return
      }

      // Kept exactly as sent, thought signatures and all: Gemini needs its own
      // parts back to carry on its reasoning across tool calls.
      contents.push({ role: 'model', parts: out.parts })
      const calls = out.parts.filter((p) => p.functionCall)
      if (!calls.length) {
        const said = out.parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('')
        yield { type: 'result', subtype: 'success', result: said }
        return
      }

      const answers = []
      const pictures = []
      for (const part of calls) {
        const call = part.functionCall
        const id = call.id ?? `g${++seq}`
        const entry = tools.get(call.name)
        yield {
          type: 'stream_event',
          event: { type: 'content_block_start', content_block: { type: 'tool_use', id, name: entry?.badge ?? call.name } },
        }
        const result = await runTool(entry, call.args, ctx)
        if (signal.aborted) {
          undo()
          yield { type: 'result', subtype: 'error_during_execution' }
          return
        }
        yield { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: result.isError }] } }
        answers.push({
          functionResponse: {
            name: call.name,
            ...(call.id ? { id: call.id } : {}),
            response: result.isError ? { error: result.text } : { output: result.text },
          },
        })
        for (const img of result.images) pictures.push({ inlineData: img })
      }
      contents.push({ role: 'user', parts: [...answers, ...pictures] })
    }
    yield { type: 'result', subtype: 'error_max_turns' }
  }

  async function* run() {
    const servers = Object.entries(options.mcpServers ?? {})
      .filter(([, s]) => s?.type === 'sdk')
      .map(([name]) => ({ name, status: 'connected' }))
    yield { type: 'system', subtype: 'init', mcp_servers: servers, model }
    for await (const message of prompt) {
      if (closed) return
      const text = typeof message?.message?.content === 'string' ? message.message.content : ''
      if (!text) continue
      yield* turn(text)
    }
  }

  const iterator = run()
  return {
    [Symbol.asyncIterator]: () => iterator,
    next: (v) => iterator.next(v),
    interrupt: async () => controller?.abort(),
    close: () => {
      closed = true
      controller?.abort()
    },
  }
}

/** Check a Gemini key, for the setup screen. */
export async function checkGeminiKey(key) {
  if (!/^[\w-]{30,60}$/.test(String(key ?? ''))) {
    return { ok: false, message: 'That does not look like a Gemini API key. Copy it again from Google AI Studio.' }
  }
  try {
    const res = await fetch(`${api()}/models?pageSize=1`, {
      headers: { 'x-goog-api-key': key },
      signal: AbortSignal.timeout(15000),
    })
    if (res.ok) return { ok: true }
    let message = ''
    try {
      message = (await res.json())?.error?.message ?? ''
    } catch {
      /* none */
    }
    return { ok: false, message: explainFailure(res.status === 400 ? 401 : res.status, message || 'api key') }
  } catch {
    return { ok: false, message: 'Could not reach Google to check the key. Is this PC online?' }
  }
}
