// Optional search by meaning, using an embedding model served by Ollama.
import { createHash } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { loadSessions, pieces } from './chats.mjs'
import { DECISION, HANDOFF, load, mark } from './memory.mjs'
import { directory } from './project.mjs'
import { check, clip, folder, read, stat, writeAtomic } from './store.mjs'

const BATCH = 32
const CACHE_LIMIT = 256 * 1024 * 1024
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 32)
const join = (record, keys) => clip(keys.map(key => record[key]).filter(Boolean).join('\n'), 4000)
const isVector = value => Array.isArray(value) && value.length > 0 && value.every(Number.isFinite)

function settings() {
  const url = new URL(process.env.MEM_CORTEX_EMBED_URL || 'http://127.0.0.1:11434')
  check(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || process.env.MEM_CORTEX_EMBED_REMOTE === '1',
    'Semantic search only uses a model on this computer. Set MEM_CORTEX_EMBED_REMOTE=1 to send your notes to ' + url.hostname)
  return { endpoint: new URL('/api/embed', url), model: process.env.MEM_CORTEX_EMBED_MODEL || 'bge-m3' }
}
// Uses its own connection, because fetch may follow proxy settings and send the
// notes of a local search to another machine.
function post(url, data) {
  const { request, Agent } = url.protocol === 'https:' ? https : http
  return new Promise((done, fail) => {
    const req = request(url, { method: 'POST', agent: new Agent(), timeout: 120000, headers: { 'content-type': 'application/json' } }, async res => {
      try {
        res.setEncoding('utf8')
        let text = ''
        for await (const part of res) text += part
        done({ ok: res.statusCode === 200, status: res.statusCode, text })
      } catch (error) { fail(error) }
    })
    req.on('timeout', () => req.destroy(new Error('Timeout'))).on('error', fail).end(JSON.stringify(data))
  })
}
async function embed({ endpoint, model }, input) {
  let response
  try {
    response = await post(endpoint, { model, input })
  } catch { throw new Error('No answer from Ollama at ' + endpoint.origin + '. Start it, or search without --semantic.') }
  let body = null
  try { body = JSON.parse(response.text) } catch {} // Reported below.
  check(response.ok, 'Ollama refused: ' + (body?.error ?? response.status) + '. You may need: ollama pull ' + model)
  check(body?.embeddings?.length === input.length && body.embeddings.every(isVector),
    'Unexpected answer from the embedding model')
  return body.embeddings
}
function similarity(a, b) {
  let dot = 0, x = 0, y = 0
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2 }
  return a.length === b.length && x && y ? dot / Math.sqrt(x * y) : 0
}
function documents(root) {
  const { records, ledger, work, state, disputed } = load(root)
  return [
    ...[...records.values()].map(record => ({ text: join(record, HANDOFF.texts), hit: { type: 'handoff', current: state.tips.includes(record), record } })),
    ...ledger.map(d => ({ text: join(d.record, DECISION.texts), hit: { type: 'decision', ...d } })),
    ...state.inherited.flatMap(({ scope, in_force: inForce }) => inForce.map(record => ({ text: join(record, DECISION.texts), hit: mark(disputed, { type: 'decision', state: 'in_force', scope, record }) }))),
    ...work.tasks.map(task => ({ text: join(task, ['title', 'note']), hit: { type: 'task', task } })),
    ...loadSessions(directory(root)).flatMap(session => session.messages.flatMap(({ role, text }) => pieces(text, 1500).map(part => ({
      text: session.title + '\n' + part, hit: { type: 'session', id: session.id, source: session.source, title: session.title, updated: session.updated, role, text: clip(part.trim(), 280) } }))))
  ]
}
export async function searchMeaning(root, query) {
  const config = settings()
  const docs = documents(root)
  if (!docs.length) return []
  const cacheDir = folder(path.join(directory(root, true), 'cache'), true)
  const file = path.join(cacheDir, 'vectors-' + hash(config.model) + '.json')
  let known = {}
  try { if (stat(file)) known = JSON.parse(read(file, CACHE_LIMIT)) } catch {} // A damaged cache is rebuilt.
  const vectors = new Map()
  for (const { text } of docs) if (isVector(known?.[hash(text)])) vectors.set(hash(text), known[hash(text)])
  const missing = [...new Map(docs.map(d => [hash(d.text), d.text]))].filter(([key]) => !vectors.has(key))
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH)
    const found = await embed(config, batch.map(([, text]) => text))
    batch.forEach(([key], n) => vectors.set(key, found[n].map(v => +v.toFixed(5))))
  }
  // Texts that are gone leave the cache too.
  if (missing.length || Object.keys(known ?? {}).length !== vectors.size) writeAtomic(file, JSON.stringify(Object.fromEntries(vectors)))
  const [target] = await embed(config, [query])
  const best = docs.map(({ text, hit }) => ({ score: +similarity(vectors.get(hash(text)), target).toFixed(3), ...hit })).sort((a, b) => b.score - a.score)
  const seen = new Set()
  return best.filter(hit => hit.type !== 'session' || (!seen.has(hit.id) && seen.add(hit.id))).slice(0, 10)
}
