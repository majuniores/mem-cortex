import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { approved, choice, cli, fails, home, note, ok, run, started, temporary, tools } from './helpers.mjs'

// A server in this process needs an asynchronous child, or both would wait.
const later = (root, args, env = {}) => new Promise(done => execFile(process.execPath, [cli, ...args],
  { cwd: root, env: { ...process.env, MEM_CORTEX_HOME: home, ...env } }, (error, stdout, stderr) => done({ code: error ? 1 : 0, stdout, stderr })))

test('a budget shortens details but never hides a decision in force', t => {
  const a = started(t)
  for (let i = 0; i < 8; i++) approved(a, 'topic ' + 'abcdefgh'[i].repeat(5), 'Choice ' + i, '--reason', 'because '.repeat(80))
  ok(a, ...note(ok(a, 'resume').base), '--decisions', 'x '.repeat(1500))
  const full = ok(a, 'resume')
  assert.equal(full.trimmed, undefined)
  const brief = ok(a, 'resume', '--budget', '1200')
  assert.ok(JSON.stringify(brief).length / 4 <= 1200)
  assert.equal(brief.base, full.base)
  assert.deepEqual(brief.decisions.in_force.map(r => r.decision), full.decisions.in_force.map(r => r.decision))
  assert.ok(brief.trimmed.length)
  const tiny = ok(a, 'resume', '--budget', '200')
  assert.equal(tiny.over_budget, true)
  assert.equal(tiny.decisions.in_force.length, 8)
  fails(a, /budget/, 'resume', '--budget', 'lots')
  assert.ok(tools(a, [['cortex_resume', { budget: '1200' }]])[0].trimmed)
})
test('a proposal can be approved and a decision revoked by ID', t => {
  const a = started(t)
  const old = approved(a, 'database', 'Use Supabase')
  const { saved } = ok(a, ...choice('database', 'Use MySQL', '--reason', 'Already hosted'))
  fails(a, new RegExp(old), 'approve', saved, '--agent', 'owner', '--source', 'Call')
  const now = ok(a, 'approve', saved, '--agent', 'owner', '--source', 'Call', '--replaces', old).saved
  const { in_force, proposed } = ok(a, 'resume').decisions
  assert.deepEqual([in_force[0].decision, in_force[0].source, in_force[0].reason], ['Use MySQL', 'Call', 'Already hosted'])
  assert.equal(proposed.length, 0)
  fails(a, /not a proposal/i, 'approve', now, '--agent', 'owner', '--source', 'Call')
  ok(a, 'revoke', now, '--agent', 'owner', '--source', 'Call')
  assert.equal(ok(a, 'resume').decisions.in_force.length, 0)
})

const chatgpt = [{ id: '1', conversation_id: '1', title: 'Real estate finder', create_time: 1.76e9, update_time: 1.76e9 + 60, current_node: 'c',
  mapping: { root: { id: 'root', message: null, parent: null },
    a: { id: 'a', parent: 'root', message: { author: { role: 'user' }, create_time: 1.76e9, content: { content_type: 'text', parts: ['O comprador informa o que procura'] } } },
    x: { id: 'x', parent: 'a', message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['An abandoned answer'] } } },
    c: { id: 'c', parent: 'a', message: { author: { role: 'assistant' }, create_time: 1.76e9 + 60, content: { content_type: 'text', parts: ['Use a chave sk-' + 'a1'.repeat(15), { image: 1 }] } } } } },
  { id: '2', title: 'Another client', create_time: 1.76e9, mapping: { a: { id: 'a', parent: null, message: { author: { role: 'user' }, content: { parts: ['Confidential matter'] } } } } }]
const claude = [{ uuid: 'z', name: 'Busca de imóveis', created_at: '2026-01-02T03:04:05Z', updated_at: '2026-01-02T03:05:05Z',
  chat_messages: [{ sender: 'human', text: 'Compare os corretores', created_at: '2026-01-02T03:04:05Z' }, { sender: 'assistant', content: [{ type: 'text', text: 'Lista pronta' }] }] }]
function exported(t, data) {
  const file = path.join(temporary(t), 'conversations.json')
  fs.writeFileSync(file, JSON.stringify(data))
  return file
}
test('importing chats requires choosing which ones belong to the project', t => {
  const a = started(t), file = exported(t, chatgpt)
  fails(a, /--match/, 'import-chats', file)
  assert.deepEqual(ok(a, 'import-chats', file, '--match', 'comprador'), { matched: 1, skipped: 1, added: 1, updated: 0, redacted: 1, truncated: 0, unreadable: 0 })
  assert.equal(ok(a, 'search', 'confidential').total, 0)
  const found = ok(a, 'search', 'COMPRADOR procura')
  assert.equal(found.sessions_total, 1)
  assert.deepEqual([found.sessions[0].source, found.sessions[0].title], ['chatgpt', 'Real estate finder'])
  assert.match(found.sessions[0].excerpts[0].text, /comprador informa/)
  assert.equal(ok(a, 'search', 'abandoned').total, 0)
  const dir = path.join(a, '.mem-cortex', 'sessions')
  assert.ok(!fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8').includes('a1a1a1'))
  assert.deepEqual(ok(a, 'import-chats', file, '--match', 'comprador').added, 0)
})
test('Claude chats import with accents, roles and dates', t => {
  const a = started(t)
  assert.equal(ok(a, 'import-chats', exported(t, claude), '--all').added, 1)
  const [session] = ok(a, 'search', 'imoveis').sessions
  assert.deepEqual([session.source, session.updated], ['claude', '2026-01-02T03:05:05.000Z'])
  assert.equal(ok(a, 'search', 'lista', 'corretores').sessions[0].excerpts[0].role, 'user')
  assert.equal(tools(a, [['cortex_search', { query: 'corretores' }]])[0].sessions_total, 1)
})
test('chats never enter resume or an export, and unknown files are refused', t => {
  const a = started(t), out = path.join(temporary(t), 'x.json')
  ok(a, 'import-chats', exported(t, claude), '--all')
  assert.ok(!JSON.stringify(ok(a, 'resume')).includes('corretores'))
  ok(a, 'export', out, '--plain')
  assert.ok(!fs.readFileSync(out, 'utf8').includes('corretores'))
  fails(a, /not a ChatGPT or Claude export/i, 'import-chats', exported(t, { hello: 1 }), '--all')
})

// Stands in for Ollama: words about property point one way, the rest another.
async function embedder(t) {
  let texts = 0
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', part => { body += part })
    req.on('end', () => {
      const { input } = JSON.parse(body)
      texts += input.length
      res.end(JSON.stringify({ embeddings: input.map(text => /house|apartment|real estate/i.test(text) ? [1, 0.1] : [0.1, 1]) }))
    })
  })
  await new Promise(ready => server.listen(0, '127.0.0.1', ready))
  t.after(() => server.close())
  return { url: 'http://127.0.0.1:' + server.address().port, count: () => texts }
}
test('semantic search finds related meaning through a local model and reuses vectors', async t => {
  const a = started(t), model = await embedder(t), env = { MEM_CORTEX_EMBED_URL: model.url }
  approved(a, 'product', 'Match buyers with real estate')
  approved(a, 'editor', 'Indent with spaces')
  const ask = async () => JSON.parse((await later(a, ['search', 'house', 'or', 'apartment', '--semantic'], env)).stdout)
  const { semantic } = await ask()
  assert.equal(semantic[0].record.decision, 'Match buyers with real estate')
  assert.equal(semantic[0].state, 'in_force')
  assert.ok(semantic[0].score > semantic[1].score)
  const before = model.count()
  await ask()
  assert.equal(model.count(), before + 1)
})
test('semantic search never sends notes to another computer by accident', async t => {
  const a = started(t)
  approved(a, 'product', 'Match buyers')
  const remote = await later(a, ['search', 'x', '--semantic'], { MEM_CORTEX_EMBED_URL: 'http://example.com' })
  assert.match(remote.stderr, /this computer/)
  const off = await later(a, ['search', 'x', '--semantic'], { MEM_CORTEX_EMBED_URL: 'http://127.0.0.1:9' })
  assert.match(off.stderr, /Ollama/)
  assert.equal(run(a, ['search', 'match']).status, 0)
})

async function panel(t, root) {
  const child = spawn(process.execPath, [cli, 'panel', '--port', '0'], { cwd: root, env: { ...process.env, MEM_CORTEX_HOME: home } })
  t.after(() => child.kill())
  const line = await new Promise((done, fail) => {
    let text = ''
    child.stdout.on('data', part => { text += part; if (text.includes('}')) done(text) })
    child.on('exit', () => fail(new Error('panel stopped')))
  })
  const url = new URL(JSON.parse(line).url)
  const token = url.hash.slice('#token='.length)
  const call = (route, { method = 'GET', body, headers = {}, key = token } = {}) => new Promise((done, fail) => {
    const req = http.request({ host: '127.0.0.1', port: url.port, path: route, method, headers: { 'x-mem-cortex-token': key, 'content-type': 'application/json', ...headers } }, res => {
      let text = ''
      res.on('data', part => { text += part })
      res.on('end', () => done({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }))
    })
    req.on('error', fail)
    req.end(body && JSON.stringify(body))
  })
  return { call }
}
test('the panel shows the memory and lets the user settle a proposal', async t => {
  const a = started(t)
  const { saved } = ok(a, ...choice('database', 'Use MySQL'))
  const { call } = await panel(t, a)
  const page = await call('/', { key: '' })
  assert.equal(page.status, 200)
  assert.ok(!page.text.includes('MySQL'))
  assert.match(page.headers['content-security-policy'], /default-src 'none'/)
  const state = (await call('/api/state')).json()
  assert.equal(state.state.decisions.proposed[0].id, saved)
  assert.equal((await call('/api/approve', { method: 'POST', body: { id: saved, source: 'Owner in the panel' } })).status, 200)
  assert.equal(ok(a, 'resume').decisions.in_force[0].source, 'Owner in the panel')
  assert.equal((await call('/api/search?q=mysql')).json().decisions_total, 2)
  const refused = await call('/api/approve', { method: 'POST', body: { id: saved, source: 'again' } })
  assert.equal(refused.status, 400)
  assert.match(refused.json().error, /not a proposal/i)
})
test('the panel refuses requests without its token or from another site', async t => {
  const a = started(t)
  ok(a, ...choice('database', 'Use MySQL'))
  const { call } = await panel(t, a)
  assert.equal((await call('/api/state', { key: '' })).status, 403)
  assert.equal((await call('/api/state', { key: 'wrong' })).status, 403)
  assert.equal((await call('/api/state', { headers: { host: 'evil.example' } })).status, 403)
  assert.equal((await call('/api/state', { headers: { origin: 'http://evil.example' } })).status, 403)
  assert.equal((await call('/../package.json')).status, 404)
  assert.equal((await call('/api/approve')).status, 404)
})
