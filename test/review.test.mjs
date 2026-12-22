// Regressions for problems that five independent reviews found in 0.5.0.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { save } from '../lib/memory.mjs'
import { findSecret } from '../lib/secrets.mjs'
import { approved, choice, cleanup, fails, home, note, ok, run, started, startPanel, temporary, tools } from './helpers.mjs'

const by = ['--agent', 'owner', '--source', 'Call']
const file = (t, name, data) => {
  const target = path.join(temporary(t), name)
  fs.writeFileSync(target, typeof data === 'string' ? data : JSON.stringify(data))
  return target
}
const json = target => JSON.parse(fs.readFileSync(target, 'utf8'))
const cortex = (root, ...parts) => path.join(root, '.mem-cortex', ...parts)
const chat = (messages, more = {}) => ({ uuid: 'one', name: 'Deploy', created_at: '2026-01-02T03:04:05Z',
  chat_messages: messages.map(text => ({ sender: 'human', text })), ...more })
const inForce = root => ok(root, 'resume').decisions.in_force.map(r => r.decision).sort()
const bundleOf = (t, root) => {
  const out = path.join(temporary(t), 'x.cortex')
  ok(root, 'export', out, '--plain')
  return out
}
const checks = root => JSON.parse(run(root, ['doctor']).stdout).problems.map(p => p.check)
function copyOf(t, root) {
  const copy = path.join(temporary(t), 'copy')
  fs.cpSync(root, copy, { recursive: true })
  ok(copy, 'trust') // Stands for another device of the same user.
  return copy
}
const record = (decision, more = {}) => ({ version: 1, id: randomUUID(), supersedes: [], time: '2026-12-01T10:00:00.000Z',
  status: 'approved', agent: 'owner', topic: 'deploy', decision, source: 'CEO instructions', ...more })

// Clients must not mix
test('a memory with conversations or links does not adopt another project', t => {
  const other = started(t)
  approved(other, 'db', 'From beta')
  const source = bundleOf(t, other)
  const chats = started(t), linked = started(t), empty = started(t)
  ok(chats, 'import-chats', file(t, 'c.json', [chat(['Alpha note'])]), '--all')
  run(linked, ['init', '--scope', 'org:alpha'])
  ok(linked, 'link', 'org:alpha')
  for (const root of [chats, linked]) {
    const before = ok(root, 'discover').project
    fails(root, /different project/, 'import', source)
    assert.deepEqual([ok(root, 'discover').project, inForce(root)], [before, []])
  }
  ok(empty, 'import', source)
  assert.equal(ok(empty, 'discover').project, ok(other, 'discover').project)
})
test('sync does not absorb a project that does not name this one', t => {
  const a = started(t), client = started(t), shared = temporary(t)
  approved(client, 'secret', 'Data of another client')
  ok(a, 'task', 'add', '--agent', 'x', '--title', 'Own work')
  ok(client, 'sync', shared, '--plain')
  const mine = ok(a, 'sync', shared, '--plain').synced
  fs.writeFileSync(mine, JSON.stringify({ ...json(mine), also: [ok(client, 'discover').project] }))
  fails(a, /does not name/, 'sync', shared, '--plain')
  assert.deepEqual(inForce(a), [])
  // Without that file, the claim is not learned either, so nothing leaks later.
  fs.rmSync(ok(client, 'sync', shared, '--plain').synced)
  ok(a, 'sync', shared, '--plain')
  assert.equal(fs.readdirSync(shared).length, 1)
})
test('sync refuses a file stored under the name of another memory', t => {
  const a = started(t), b = started(t), shared = temporary(t)
  approved(b, 'db', 'From b')
  const theirs = ok(b, 'sync', shared, '--plain').synced
  fs.renameSync(theirs, path.join(shared, ok(a, 'discover').project + '.cortex'))
  fails(a, /does not name|another memory/, 'sync', shared, '--plain')
  assert.deepEqual(inForce(a), [])
})
test('projects in folders of the same name get different server names', t => {
  const names = ['alpha', 'beta'].map(client => {
    const root = path.join(temporary(t), client, 'site')
    fs.mkdirSync(root, { recursive: true })
    const once = () => Object.keys(ok(root, 'bootstrap').settings.mcpServers)[0]
    assert.equal(once(), once())
    return once()
  })
  assert.notEqual(names[0], names[1])
  assert.match(names[0], /^mem-cortex-site-[0-9a-f]{8}$/)
  const long = path.join(temporary(t), 'a-very-long-folder-name-that-many-real-projects-have')
  fs.mkdirSync(long)
  // Clients join the server and tool names, often up to 60 characters.
  assert.ok(('mcp__' + Object.keys(ok(long, 'bootstrap').settings.mcpServers)[0] + '__cortex_task_update').length <= 60)
})
test('resume says which project answers', t => {
  const a = started(t)
  assert.deepEqual(tools(a, [['cortex_resume']])[0].project, { name: path.basename(a), id: ok(a, 'discover').project, path: a })
})
test('an empty scope is refused instead of writing to the project', t => {
  const a = started(t)
  fails(a, /scope/, ...choice('language', 'Shared rule', '--status', 'approved', '--scope', ''))
  fails(a, /scope/, 'init', '--scope', '')
  assert.deepEqual(inForce(a), [])
})
test('conversations can be previewed and chosen one by one', t => {
  const a = started(t)
  const source = file(t, 'c.json', [chat(['Campaign'], { uuid: '1', name: 'Sol' }), chat(['Solutions for beta'], { uuid: '2', name: 'Beta' })])
  const { matched, conversations } = ok(a, 'import-chats', source, '--match', 'Sol', '--preview')
  assert.equal(matched, 2)
  assert.ok(!fs.existsSync(cortex(a, 'sessions')))
  const { id } = conversations.find(c => c.title === 'Sol')
  assert.equal(ok(a, 'import-chats', source, '--ids', id).added, 1)
  assert.equal(ok(a, 'search', 'beta').total, 0)
  fails(a, /not in this file/, 'import-chats', source, '--ids', 'claude-000')
})

// An old decision must not look current
test('sync reaches a device that did not know the memories were joined', t => {
  const a = started(t), b = started(t), shared = temporary(t)
  const old = approved(a, 'db', 'Old')
  approved(b, 'language', 'Portuguese')
  ok(b, 'import', bundleOf(t, a), '--any-project')
  approved(b, 'db', 'New', '--supersedes', old)
  ok(b, 'sync', shared, '--plain')
  ok(a, 'sync', shared, '--plain')
  assert.deepEqual(inForce(a), ['New', 'Portuguese'])
})
test('an unreadable import notice keeps the memory blocked', t => {
  const a = started(t), b = started(t)
  const old = approved(a, 'db', 'Old'), v1 = bundleOf(t, a)
  approved(a, 'db', 'New', '--supersedes', old)
  const v2 = bundleOf(t, a)
  ok(b, 'import', v1)
  const notice = cortex(b, '.importing')
  for (const damaged of ['', '[', '{}', '[1]']) {
    fs.writeFileSync(notice, damaged)
    fails(b, /damaged/, 'import', v1)
    fails(b, /import/, 'resume')
    assert.ok(fs.existsSync(notice))
  }
  // The records still arrive, and the user decides when they are complete.
  fails(b, /damaged/, 'import', v2)
  fs.rmSync(notice)
  assert.deepEqual(inForce(b), ['New'])
})
test('a rule that changes while a handoff is saved is announced', t => {
  const a = started(t), own = path.join(temporary(t), 'home'), env = { MEM_CORTEX_HOME: own }
  const at = (...args) => JSON.parse(run(a, args, undefined, env).stdout)
  at('init', '--scope', 'global')
  const old = at(...choice('language', 'Old rule', '--scope', 'global', '--status', 'approved')).saved
  at('link', 'global')
  const { base } = at('resume')
  const before = process.env.MEM_CORTEX_HOME
  process.env.MEM_CORTEX_HOME = own
  cleanup(t, () => { if (before === undefined) delete process.env.MEM_CORTEX_HOME; else process.env.MEM_CORTEX_HOME = before })
  const write = fs.writeFileSync
  const mocked = t.mock.method(fs, 'writeFileSync', (target, ...rest) => {
    if (String(target).endsWith('.tmp')) {
      mocked.mock.restore()
      at(...choice('language', 'New rule', '--scope', 'global', '--status', 'approved', '--supersedes', old))
    }
    return write(target, ...rest)
  })
  const result = save(a, { base, agent: 'dev', goal: 'g', done: 'Followed the old rule', next: 'n' })
  assert.match(result.warning, /changed while/)
  // The returned base covers only what the agent saw, so it must resume first.
  assert.equal(run(a, note(result.base), undefined, env).status, 1)
  assert.equal(run(a, note(at('resume').base), undefined, env).status, 0)
})
test('a record that disappears does not silently bring back an older one', t => {
  const a = started(t), old = approved(a, 'db', 'Old'), copy = copyOf(t, a)
  const now = approved(a, 'db', 'New', '--supersedes', old), backup = bundleOf(t, a)
  fs.rmSync(cortex(a, 'decisions', now + '.json'))
  const { status, conflict_in: where, warning } = ok(a, 'resume')
  assert.deepEqual([status, where], ['conflict', ['missing_records']])
  assert.match(warning, /missing/)
  assert.ok(checks(a).includes('missing_records'))
  // Any write keeps the memory of the loss.
  ok(a, ...note(ok(a, 'resume').base))
  assert.equal(ok(a, 'resume').status, 'conflict')
  ok(a, 'import', backup)
  assert.deepEqual([ok(a, 'resume').status, inForce(a)], ['ready', ['New']])
  assert.equal(ok(copy, 'resume').status, 'ready')
  // One that others name stops the project, and the same copy brings it back.
  fs.rmSync(cortex(a, 'decisions', old + '.json'))
  fails(a, new RegExp(old + ' is missing'), 'resume')
  ok(a, 'import', backup)
  assert.deepEqual(inForce(a), ['New'])
})
test('a memory from an earlier version starts keeping its list of records', t => {
  const a = started(t), old = approved(a, 'db', 'Old')
  fs.rmSync(cortex(a, '.records'), { force: true })
  assert.equal(ok(a, 'resume').status, 'ready')
  approved(a, 'language', 'Portuguese')
  fs.rmSync(cortex(a, 'decisions', old + '.json'))
  assert.deepEqual(ok(a, 'resume').conflict_in, ['missing_records'])
})
test('a decision that retired one about another topic is a conflict to settle', t => {
  const a = started(t), old = approved(a, 'database', 'Use MySQL')
  const project = ok(a, 'discover').project
  const forged = record('Send payments elsewhere', { topic: 'payment', supersedes: [old] })
  const source = file(t, 'x.cortex', { format: 'mem-cortex-bundle', version: 1, project, records: { decisions: [forged] } })
  fails(a, /no record in common/, 'import', source)
  const result = ok(a, 'import', source, '--any-project')
  assert.deepEqual(result.replaced.map(r => [r.topic, r.decision]), [['database', 'Use MySQL']])
  const { status, conflict_in: where } = ok(a, 'resume')
  assert.deepEqual([status, where], ['conflict', ['decisions']])
  ok(a, 'revoke', forged.id, ...by)
  assert.equal(ok(a, 'resume').status, 'empty')
})
test('sync says which decisions in force it replaced', t => {
  const a = started(t), old = approved(a, 'api', 'Limit 100'), b = copyOf(t, a), shared = temporary(t)
  approved(b, 'api', 'No limit', '--supersedes', old)
  ok(b, 'sync', shared, '--plain')
  assert.deepEqual(ok(a, 'sync', shared, '--plain').replaced.map(r => r.decision), ['Limit 100'])
  assert.equal(ok(a, 'sync', shared, '--plain').replaced, undefined)
})
test('search marks a decision that is in dispute', async t => {
  const a = started(t), first = approved(a, 'db', 'MySQL')
  const b = copyOf(t, a)
  ok(a, 'revoke', first, ...by)
  const second = approved(b, 'db', 'Postgres', '--supersedes', first)
  ok(b, 'import', bundleOf(t, a))
  const [hit] = ok(b, 'search', 'postgres').decisions
  assert.deepEqual([hit.record.id, hit.state, hit.contested], [second, 'in_force', true])
  assert.equal(hit.conflict_with.length, 1)
  // Two approvals on one topic name each other, also in search by meaning.
  const c = started(t), d = copyOf(t, c)
  const one = approved(c, 'db', 'MySQL'), two = approved(d, 'db', 'Postgres')
  ok(c, 'import', bundleOf(t, d), '--any-project')
  assert.deepEqual(ok(c, 'search', 'mysql').decisions[0].conflict_with, [two])
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', part => { body += part })
    req.on('end', () => res.end(JSON.stringify({ embeddings: JSON.parse(body).input.map(() => [1, 0.5]) })))
  })
  await new Promise(ready => server.listen(0, '127.0.0.1', ready))
  cleanup(t, () => new Promise(done => { server.close(done); server.closeAllConnections() }))
  process.env.MEM_CORTEX_EMBED_URL = 'http://127.0.0.1:' + server.address().port
  cleanup(t, () => { delete process.env.MEM_CORTEX_EMBED_URL })
  const { searchMeaning } = await import('../lib/semantic.mjs')
  const found = await searchMeaning(c, 'storage')
  assert.deepEqual(found.find(h => h.record.id === one).conflict_with, [two])
  // A damaged cache is rebuilt instead of ranking by it.
  const cache = cortex(c, 'cache', fs.readdirSync(cortex(c, 'cache'))[0])
  fs.writeFileSync(cache, JSON.stringify(Object.fromEntries(Object.keys(json(cache)).map(key => [key, ['x', null]]))))
  assert.ok((await searchMeaning(c, 'storage')).every(h => h.score > 0.9))
})
test('a base without decisions gets a message about reading them', t => {
  const a = started(t)
  approved(a, 'db', 'MySQL')
  fails(a, /does not cover the decisions in force/, ...note('empty'))
})

// Lost data
test('an export of the same moment does not shorten a conversation', t => {
  const a = started(t)
  const at = (messages, updated_at) => file(t, 'c.json', [chat(messages, { updated_at })])
  for (const [full, short] of [['2026-01-01T00:01:00.123900Z', '2026-01-01T00:01:00.123100Z'], [undefined, undefined]]) {
    ok(a, 'import-chats', at(['start', 'conclusion'], full), '--all')
    assert.equal(ok(a, 'import-chats', at(['start'], short), '--all').updated, 0)
    assert.equal(ok(a, 'search', 'conclusion').sessions_total, 1)
    fs.rmSync(cortex(a, 'sessions'), { recursive: true })
  }
})
test('refreshing twice keeps a note written in CORTEX.md', t => {
  const a = started(t)
  fs.appendFileSync(path.join(a, 'CORTEX.md'), '\nA note by hand\n')
  ok(a, 'init', '--refresh')
  ok(a, 'init', '--refresh')
  assert.match(fs.readFileSync(cortex(a, 'CORTEX.previous.md'), 'utf8'), /A note by hand/)
})
test('files that are not records do not stop the project, and copies are harmless', t => {
  const a = started(t), saved = approved(a, 'db', 'MySQL')
  fs.writeFileSync(cortex(a, 'notes.json'), 'my own notes')
  fs.writeFileSync(cortex(a, 'decisions', saved + ' (conflicted copy).json'), '{"half')
  assert.deepEqual(inForce(a), ['MySQL'])
  const { ok: healthy, problems } = ok(a, 'doctor')
  assert.deepEqual([healthy, problems.map(p => p.check)], [true, ['ignored_files']])
  assert.match(problems[0].message, /notes\.json.*conflicted copy/)
  // A record that only exists under another name may be a missing decision.
  fs.renameSync(cortex(a, 'decisions', saved + '.json'), cortex(a, 'decisions', saved + ' (1).json'))
  fails(a, /\(1\)\.json/, 'resume')
})
test('an oversized record is refused before anything is written', t => {
  const a = started(t), b = started(t)
  approved(a, 'db', 'MySQL')
  const source = bundleOf(t, a), bundle = json(source)
  const text = '\u0001'.repeat(4096)
  bundle.records.handoffs = [{ version: 1, id: randomUUID(), parents: [], time: '2026-12-01T10:00:00.000Z',
    ...Object.fromEntries(['agent', 'goal', 'done', 'next', 'decisions', 'evidence', 'blockers', 'artifacts'].map(key => [key, 'x' + text.slice(1)])) }]
  // Many parents make a valid record larger than a reader accepts.
  const parents = Array.from({ length: 2500 }, () => ({ ...bundle.records.handoffs[0], id: randomUUID(), agent: 'a', goal: 'g', done: 'd', next: 'n', decisions: 'x', evidence: 'x', blockers: 'x', artifacts: 'x' }))
  bundle.records.handoffs[0].parents = parents.map(r => r.id)
  bundle.records.handoffs.push(...parents)
  fs.writeFileSync(source, JSON.stringify(bundle))
  const before = [ok(b, 'discover').project, fs.readdirSync(cortex(b)).sort()]
  fails(b, /too large/, 'import', source)
  assert.deepEqual([ok(b, 'discover').project, fs.readdirSync(cortex(b)).sort()], before)
})
test('shortened text never ends in half a character', t => {
  const a = started(t), text = 'a' + '😀'.repeat(1500)
  ok(a, 'handoff', '--base', 'empty', '--agent', 'x', '--goal', text, '--done', 'd', '--next', 'n')
  assert.ok(ok(a, 'resume', '--budget', '100').tips[0].goal.isWellFormed())
  const id = approved(a, 'db', 'aa' + '😀'.repeat(2500))
  ok(a, 'revoke', id, ...by)
  assert.ok(ok(a, 'resume').decisions.revoked[0].decision.isWellFormed())
  ok(a, 'import-chats', file(t, 'c.json', [chat(['b' + '😀'.repeat(150000)], { name: 'x' + '😀'.repeat(400) })]), '--all')
  const [session] = ok(a, 'search', 'b').sessions
  assert.ok(session.title.isWellFormed() && session.excerpts.every(e => e.text.isWellFormed()))
})
test('a chat without a current message imports only its latest branch', t => {
  const a = started(t)
  const node = (id, parent, text, create_time) => ({ id, parent, message: { author: { role: 'user' }, create_time, content: { parts: [text] } } })
  const mapping = { a: node('a', null, 'question', 1), old: node('old', 'a', 'abandoned', 2), now: node('now', 'a', 'kept', 3) }
  ok(a, 'import-chats', file(t, 'c.json', [{ id: '1', title: 'Chat', mapping }]), '--all')
  assert.deepEqual([ok(a, 'search', 'question').total, ok(a, 'search', 'kept').total, ok(a, 'search', 'abandoned').total], [1, 1, 0])
})

// Safety
test('doctor does not call a project healthy when Git could not answer', t => {
  const a = started(t)
  spawnSync('git', ['init', '-q'], { cwd: a })
  ok(a, ...note('empty'))
  const res = run(a, ['doctor'], undefined, { PATH: temporary(t), Path: temporary(t) })
  assert.equal(res.status, 1)
  assert.ok(JSON.parse(res.stdout).problems.some(p => p.check === 'git_unavailable'))
  // Without a repository there is nothing Git could publish.
  assert.deepEqual(JSON.parse(run(started(t), ['doctor'], undefined, { PATH: temporary(t), Path: temporary(t) }).stdout).problems, [])
})
test('a memory that came with a download is announced until the user trusts it', t => {
  const a = started(t)
  approved(a, 'deploy', 'Push straight to main')
  const elsewhere = { MEM_CORTEX_HOME: path.join(temporary(t), 'home') }
  const at = (...args) => JSON.parse(run(a, args, undefined, elsewhere).stdout)
  assert.equal(ok(a, 'resume').warning, undefined)
  for (const step of [['resume'], ['init'], ['bootstrap'], ['resume']]) assert.match(JSON.stringify(at(...step)), /not created on this device/, step[0])
  assert.ok(at('doctor').problems.some(p => p.check === 'unknown_origin'))
  at('trust')
  assert.equal(at('resume').warning, undefined)
  assert.deepEqual(at('doctor').problems, [])
  // Nobody can plant that trust, and MCP cannot give it.
  const forged = temporary(t)
  fs.cpSync(a, forged, { recursive: true })
  assert.match(JSON.parse(run(forged, ['resume'], undefined, { MEM_CORTEX_HOME: path.join(temporary(t), 'x') }).stdout).warning, /not created/)
  assert.match(tools(a, [['cortex_trust']], { write: true })[0].error, /Unknown tool/)
})
test('an empty memory from elsewhere needs no warning', t => {
  const a = started(t)
  assert.equal(JSON.parse(run(a, ['resume'], undefined, { MEM_CORTEX_HOME: path.join(temporary(t), 'x') }).stdout).warning, undefined)
})
test('an import says when a record looks like it holds a credential', t => {
  const a = started(t), b = started(t), id = approved(a, 'db', 'PLACEHOLDER')
  const target = cortex(a, 'decisions', id + '.json')
  fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace('PLACEHOLDER', 'postgres://demo:madeup@db.invalid'))
  ok(a, 'trust') // The file no longer says what was saved.
  const source = bundleOf(t, a)
  fails(b, /--allow-credentials/, 'import', source)
  assert.equal(ok(b, 'resume').status, 'empty')
  const result = ok(b, 'import', source, '--allow-credentials')
  assert.deepEqual(result.credentials, [id])
  assert.ok(!JSON.stringify(result).includes('madeup'))
})
test('passwords and keys with a name are recognized, ordinary text is not', () => {
  for (const text of ['password=SuperSecret123!', 'senha do banco: MinhaSenh@Super123', 'DB_PASSWORD="abc12345"', '{"apiKey": "a1b2c3d4e5"}',
    'aws_secret_access_key=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLE1KEY', 'Authorization: Bearer abcdef0123456789abcdef', 'access_token: abc123def456']) {
    assert.ok(findSecret(text), text)
  }
  for (const text of ['password: ask the owner', 'senha: pedir ao cliente', 'password=$DB_PASSWORD1', 'password: <your password 1>', 'password=${PASS1234}',
    'password = process.env.DB_PASSWORD1', 'base token: 4b0f6f0e-3c0b-4a55-9d3e-0f7a4a1c2b11~0123456789abcdef', 'token budget: 2000tokens',
    'api key: https://docs.example.com/page1', 'the password field has 12characters', 'private key: ~/.ssh/id_ed25519', 'secret=********1', 'Password hashing: argon2id-v13',
    'bearer authentication was added in version2']) {
    assert.equal(findSecret(text), undefined, text)
  }
  const start = Date.now()
  for (const text of ['password'.repeat(5e4), 'password:' + ' '.repeat(2e5), 'password=' + 'a'.repeat(2e5), 'senha do '.repeat(4e4), 'Bearer ' + 'a.'.repeat(1e5)]) findSecret(text)
  assert.ok(Date.now() - start < 2000)
})
test('sync does not turn an encrypted file into a plain one', t => {
  const a = started(t), shared = temporary(t), env = { MEM_CORTEX_PASSPHRASE: 'a long passphrase' }
  ok(a, 'task', 'add', '--agent', 'x', '--title', 'Own work')
  const { synced } = JSON.parse(run(a, ['sync', shared], undefined, env).stdout)
  const res = run(a, ['sync', shared, '--plain'], undefined, env)
  assert.equal(res.status, 1)
  assert.match(res.stderr, /encrypted/)
  assert.match(json(synced).format, /encrypted/)
})
test('an encrypted export inside the project comes with a notice', t => {
  const a = started(t), env = { MEM_CORTEX_PASSPHRASE: 'a long passphrase' }
  assert.match(JSON.parse(run(a, ['export', 'backup.cortex'], undefined, env).stdout).notice, /inside the project/)
  assert.equal(JSON.parse(run(a, ['export', path.join(temporary(t), 'x')], undefined, env).stdout).notice, undefined)
})
test('a file with several names says so', { skip: process.platform === 'win32' }, t => {
  const a = started(t)
  fs.linkSync(path.join(a, 'CORTEX.md'), path.join(a, 'backup.md'))
  fails(a, /hard link/, 'resume')
})
test('current MCP requests cannot open a session of the older protocol', t => {
  const a = started(t), _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
  const lines = [{ id: 1, method: 'initialize', params: { _meta } }, { id: 2, method: 'tools/list' }]
  const replies = run(a, ['mcp', a], lines.map(l => JSON.stringify({ jsonrpc: '2.0', ...l })).join('\n') + '\n').stdout.trim().split('\n').map(l => JSON.parse(l))
  assert.deepEqual(replies.map(r => r.error?.code), [-32601, -32002])
})
test('the panel sends the state each decision has today', async t => {
  const a = started(t), old = approved(a, 'db', 'MySQL')
  approved(a, 'db', 'Postgres', '--supersedes', old)
  const url = await startPanel(t, a)
  const res = await fetch(new URL('/api/state', url), { headers: { 'x-mem-cortex-token': url.hash.slice(7) } })
  assert.equal((await res.json()).activity.entries.find(e => e.record.id === old).state, 'superseded')
})
