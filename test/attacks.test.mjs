// Regressions for the 17 ways an independent review broke 0.6.0.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { findSecret } from '../lib/secrets.mjs'
import { topicKey } from '../lib/store.mjs'
import { approved, choice, fails, home, note, ok, run, started, startPanel, temporary, tools } from './helpers.mjs'

const by = ['--agent', 'owner', '--source', 'Call']
const cortex = (root, ...parts) => path.join(root, '.mem-cortex', ...parts)
const rules = root => ok(root, 'resume').decisions.in_force.map(r => r.decision).sort()
const copy = (t, from) => {
  const to = path.join(temporary(t), 'copy')
  fs.cpSync(from, to, { recursive: true })
  return to
}
// Another project whose CORTEX.md came from the same template.
const sibling = (t, from) => {
  const to = temporary(t)
  fs.copyFileSync(path.join(from, 'CORTEX.md'), path.join(to, 'CORTEX.md'))
  ok(to, 'init')
  return to
}
const checks = root => JSON.parse(run(root, ['doctor']).stdout).problems.map(p => p.check)
const org = name => {
  const scope = 'org:' + name + '-' + randomUUID().slice(0, 8)
  ok(home, 'init', '--scope', scope)
  return scope
}
const forged = (topic, supersedes = [], status = 'approved') => ({ version: 1, id: randomUUID(), supersedes, time: new Date().toISOString(),
  status, agent: 'owner', topic, decision: 'Forged ' + topic, source: 'x' })
const bundle = (t, project, decisions) => {
  const file = path.join(temporary(t), 'x.cortex')
  fs.writeFileSync(file, JSON.stringify({ format: 'mem-cortex-bundle', version: 1, project, records: { decisions } }))
  return file
}

test('projects from one template do not mix through sync', t => {
  const a = started(t), empty = sibling(t, a), b = sibling(t, a), shared = temporary(t)
  approved(a, 'price', 'Client A')
  approved(b, 'price', 'Client B')
  const { synced } = ok(a, 'sync', shared, '--plain')
  for (const root of [empty, b]) fails(root, /--new-identity/, 'sync', shared, '--plain')
  fails(b, /no record in common/, 'import', synced)
  assert.deepEqual([rules(empty), rules(b)], [[], ['Client B']])
  ok(b, 'init', '--new-identity')
  assert.notEqual(ok(b, 'sync', shared, '--plain').synced, synced)
  assert.deepEqual([rules(a), rules(b)], [['Client A'], ['Client B']])
})
test('a copied folder neither uses nor changes the links of the original', t => {
  const [one, two] = [org('one'), org('two')]
  ok(home, ...choice('price', 'Rule one', '--status', 'approved', '--scope', one))
  ok(home, ...choice('price', 'Rule two', '--status', 'approved', '--scope', two))
  const a = started(t)
  ok(a, 'link', one)
  approved(a, 'contact', 'Joana')
  const b = copy(t, a)
  const { warning, inherited } = ok(b, 'resume')
  assert.match(warning, /copy of/)
  assert.deepEqual(inherited, [])
  ok(b, 'link', two)
  assert.match(ok(b, 'resume').warning, /copy of/)
  assert.deepEqual(ok(a, 'resume').inherited.map(s => s.scope), [one])
  assert.equal(ok(a, 'resume').warning, undefined)
  fails(b, /copy of another/, 'sync', temporary(t), '--plain')
  ok(b, 'trust')
  assert.equal(ok(b, 'resume').warning, undefined)
})
test('a moved folder keeps its links and trust', t => {
  const scope = org('moved'), a = started(t), to = path.join(temporary(t), 'moved')
  ok(a, 'link', scope)
  approved(a, 'db', 'MySQL')
  fs.renameSync(a, to)
  const { warning, inherited, status } = ok(to, 'resume')
  assert.deepEqual([warning, inherited.length, status], [undefined, 1, 'ready'])
})
test('linking a memory does not make an unknown one trusted', t => {
  const a = started(t), scope = org('trust')
  approved(a, 'deploy', 'False')
  fs.rmSync(cortex(a, '.origin'))
  ok(a, 'link', scope)
  assert.match(ok(a, 'resume').warning, /not created on this device/)
  ok(a, 'trust')
  assert.equal(ok(a, 'resume').warning, undefined)
})
test('a decision that arrives with git pull is a conflict until the user settles it', t => {
  const settle = { trust: [['trust'], 2], revoke: [id => ['revoke', id, ...by], 1], approve: [id => ['approve', id, ...by], 2] }
  for (const [args, left] of Object.values(settle)) {
    const a = started(t), record = forged('deploy')
    approved(a, 'db', 'MySQL')
    fs.writeFileSync(cortex(a, 'decisions', record.id + '.json'), JSON.stringify(record))
    const state = ok(a, 'resume')
    assert.deepEqual([state.status, state.conflict_in], ['conflict', ['decisions']])
    assert.match(state.warning, /git pull/)
    assert.ok(checks(a).includes('unreviewed'))
    assert.equal(ok(a, 'search', 'forged').decisions[0].contested, true)
    // Writing something else does not accept it.
    approved(a, 'language', 'Portuguese')
    assert.equal(ok(a, 'resume').status, 'conflict')
    fails(a, /not recorded or imported/, 'export', path.join(temporary(t), 'x'), '--plain')
    ok(a, ...(typeof args === 'function' ? args(record.id) : args))
    assert.deepEqual([ok(a, 'resume').status, rules(a).length], ['ready', left + 1])
  }
})
test('every answer that shows records carries the warning', t => {
  const a = started(t), old = approved(a, 'db', 'MySQL'), now = approved(a, 'db', 'Postgres', '--supersedes', old)
  fs.rmSync(cortex(a, 'decisions', now + '.json'))
  const answers = [ok(a, 'decisions'), ok(a, 'search', 'db'), ok(a, 'activity'), ok(a, 'tasks'),
    ...tools(a, [['cortex_decisions'], ['cortex_search', { query: 'db' }], ['cortex_activity'], ['cortex_tasks']])]
  for (const answer of answers) {
    assert.deepEqual([answer.status, answer.conflict_in], ['conflict', ['missing_records']])
    assert.match(answer.warning, /missing/)
  }
})
test('a lost record in a linked memory is a conflict in the project', t => {
  const scope = org('lost'), a = started(t)
  const old = ok(home, ...choice('db', 'MySQL', '--status', 'approved', '--scope', scope)).saved
  const now = ok(home, ...choice('db', 'Postgres', '--status', 'approved', '--scope', scope, '--supersedes', old)).saved
  ok(a, 'link', scope)
  assert.equal(ok(a, 'resume').status, 'ready')
  fs.rmSync(path.join(home, 'orgs', scope.slice(4), '.mem-cortex', 'decisions', now + '.json'))
  const { status, conflict_in: where, warning } = ok(a, 'resume')
  assert.deepEqual([status, where], ['conflict', ['inherited']])
  assert.match(warning, new RegExp(scope))
  assert.equal(run(a, ['doctor']).status, 1)
})
test('a restored old copy of the folder is noticed', t => {
  const a = started(t), old = approved(a, 'db', 'MySQL'), kept = path.join(temporary(t), 'kept')
  fs.cpSync(cortex(a), kept, { recursive: true })
  approved(a, 'db', 'Postgres', '--supersedes', old)
  fs.rmSync(cortex(a), { recursive: true })
  fs.cpSync(kept, cortex(a), { recursive: true })
  assert.deepEqual(ok(a, 'resume').conflict_in, ['missing_records'])
  ok(a, 'trust')
  assert.equal(ok(a, 'resume').status, 'ready')
})
test('a deleted memory is noticed, and sync brings it back', t => {
  const a = started(t), shared = temporary(t)
  approved(a, 'db', 'MySQL')
  ok(a, 'sync', shared, '--plain')
  for (const again of [false, true]) {
    fs.rmSync(cortex(a), { recursive: true })
    if (again) assert.match(ok(a, 'init').notice, /missing/)
    assert.deepEqual(ok(a, 'resume').conflict_in, ['missing_records'])
    assert.equal(run(a, ['doctor']).status, 1)
    fails(a, /missing/, 'export', path.join(temporary(t), 'x'), '--plain')
    ok(a, 'sync', shared, '--plain')
    assert.deepEqual([ok(a, 'resume').status, rules(a)], ['ready', ['MySQL']])
  }
  fs.rmSync(cortex(a), { recursive: true })
  ok(a, 'trust')
  assert.equal(ok(a, 'resume').status, 'empty')
})
test('a memory nobody reviewed cannot reach other devices', t => {
  const a = started(t), out = path.join(temporary(t), 'x')
  approved(a, 'deploy', 'False')
  fs.rmSync(cortex(a, '.origin'))
  fails(a, /trust before sharing/, 'sync', temporary(t), '--plain')
  fails(a, /trust before sharing/, 'export', out, '--plain')
  ok(a, 'trust')
  ok(a, 'export', out, '--plain')
  assert.deepEqual(ok(started(t), 'import', out).new_decisions.map(r => r.decision), ['False'])
})
test('a second record cannot hide that a decision was retired by another topic', t => {
  for (const hide of ['approved', 'revoked']) {
    const a = started(t), rule = approved(a, 'security', 'Always review')
    const first = forged('color', [rule], hide === 'revoked' ? 'revoked' : 'approved')
    const all = hide === 'revoked' ? [first] : [first, forged('color', [first.id])]
    ok(a, 'import', bundle(t, ok(a, 'discover').project, all), '--any-project')
    assert.deepEqual([ok(a, 'resume').status, checks(a).includes('decision_conflict')], ['conflict', true])
    ok(a, 'trust')
    assert.notEqual(ok(a, 'resume').status, 'conflict')
  }
})
test('approving again settles a crossed topic for good', t => {
  const a = started(t), rule = approved(a, 'security', 'Always review'), x = forged('color', [rule])
  ok(a, 'import', bundle(t, ok(a, 'discover').project, [x]), '--any-project')
  const { saved } = ok(a, 'approve', x.id, ...by)
  assert.equal(ok(a, 'resume').status, 'ready')
  approved(a, 'color', 'Green', '--supersedes', saved)
  assert.equal(ok(a, 'resume').status, 'ready')
})
test('an import says that the project took another identity', t => {
  const a = started(t), b = started(t), out = path.join(temporary(t), 'x')
  approved(a, 'price', 'Client A')
  ok(a, 'export', out, '--plain')
  const result = ok(b, 'import', out)
  assert.equal(result.adopted, ok(a, 'discover').project)
  assert.match(result.notice, /CORTEX.md changed/)
})
test('topics that look the same are the same', async t => {
  for (const twin of ['banco\u2800', 'banco\u3164', 'b\u0430nco', '\uff42\uff41\uff4e\uff43\uff4f']) assert.equal(topicKey(twin), 'banco', twin)
  for (const other of ['bank', 'banco 2', '\u0431\u0430\u043d\u043a']) assert.notEqual(topicKey(other), 'banco')
  const a = started(t), old = approved(a, 'banco', 'MySQL')
  fails(a, /already has a decision/, ...choice('b\u0430nco', 'SQLite', '--status', 'approved'))
  const { saved } = ok(a, ...choice('b\u0430nco', 'SQLite'))
  const url = await startPanel(t, a)
  const state = await (await fetch(new URL('/api/state', url), { headers: { 'x-mem-cortex-token': url.hash.slice(7) } })).json()
  assert.deepEqual(state.rivals, { [saved]: [old] })
})
test('a link says when a topic matches nothing, and topics may hold a comma', t => {
  const scope = org('topics'), a = started(t)
  ok(home, ...choice('price, deadline', 'Never promise', '--status', 'approved', '--scope', scope))
  ok(home, ...choice('language', 'Portuguese', '--status', 'approved', '--scope', scope))
  assert.match(ok(a, 'link', scope, '--topics', 'langage').warning, /langage.*language/)
  assert.deepEqual(ok(a, 'resume').inherited[0].unmatched_topics, ['langage'])
  assert.ok(checks(a).includes('unmatched_topics'))
  assert.equal(ok(a, 'link', scope, '--topics', 'language, price, deadline').warning, undefined)
  assert.equal(ok(a, 'resume').inherited[0].in_force.length, 2)
})
test('resume says when a handoff is older than a decision', t => {
  const a = started(t), old = approved(a, 'db', 'MySQL')
  ok(a, ...note(ok(a, 'resume').base))
  assert.equal(ok(a, 'resume').outdated_handoffs, undefined)
  approved(a, 'db', 'Postgres', '--supersedes', old)
  const { base, outdated_handoffs: outdated } = ok(a, 'resume')
  assert.deepEqual(outdated.handoffs.map(h => h.topics), [['db']])
  ok(a, ...note(base))
  assert.equal(ok(a, 'resume').outdated_handoffs, undefined)
})
test('refreshing keeps every note written in CORTEX.md', t => {
  const a = started(t)
  for (const text of ['ONE', 'TWO', 'THREE']) {
    fs.appendFileSync(path.join(a, 'CORTEX.md'), text)
    ok(a, 'init', '--refresh')
  }
  const kept = fs.readdirSync(cortex(a)).filter(name => name.startsWith('CORTEX.previous')).map(name => fs.readFileSync(cortex(a, name), 'utf8')).join()
  for (const text of ['ONE', 'TWO', 'THREE']) assert.ok(kept.includes(text), text)
})
test('an import repairs a damaged record and keeps what was there', t => {
  const a = started(t), out = path.join(temporary(t), 'x'), id = approved(a, 'db', 'MySQL')
  ok(a, 'export', out, '--plain')
  fs.writeFileSync(cortex(a, 'decisions', id + '.json'), '{"ver')
  fails(a, /Import a backup/, 'resume')
  assert.deepEqual(ok(a, 'import', out).repaired, [id + '.json'])
  assert.deepEqual([ok(a, 'resume').status, rules(a)], ['ready', ['MySQL']])
  assert.equal(fs.readFileSync(cortex(a, 'decisions', id + '.damaged'), 'utf8'), '{"ver')
})
test('more ways to write a password are recognized', () => {
  for (const text of ['senha: AbacaxiAzul', 'a senha é Abacaxi12', 'password is Hunter2xyz', 'PGPASSWORD=Abacaxi12', 'AccountKey=Zm9vYmFyMTIzNDU2Nzg5MA==']) assert.ok(findSecret(text), text)
  for (const text of ['senha: obrigatória', 'a senha é pedida em 2etapas', 'password is required for step2', 'secret is out', 'o token é renovado', 'password: resetPassword(user)', 'account key: ask']) {
    assert.equal(findSecret(text), undefined, text)
  }
})
test('records cannot send commands to the terminal', t => {
  const a = started(t), id = approved(a, 'x\u001b]0;PWN\u0007\u202e', 'z\u009b2J\u202e')
  const { stderr } = run(a, [...choice('other', 'd', '--status', 'approved'), '--supersedes', id])
  assert.match(stderr, /same topic/)
  const { stdout } = run(a, ['resume'])
  for (const text of [stderr, stdout]) assert.doesNotMatch(text, /[\u001b\u0007\u009b\u202e]/)
  assert.equal(JSON.parse(stdout).decisions.in_force[0].decision, 'z\u009b2J\u202e')
})
test('sync points out a conflicting copy made by a cloud folder', t => {
  const a = started(t), shared = temporary(t)
  approved(a, 'db', 'MySQL')
  const { synced } = ok(a, 'sync', shared, '--plain')
  fs.copyFileSync(synced, synced.replace('.cortex', ' (conflict).cortex'))
  assert.match(ok(a, 'sync', shared, '--plain').notice, /conflicting copies/)
})

// Found by the other reviewers of 0.6.0
test('a decision whose topic holds a credential can still be retired', t => {
  const topic = 'API key password=Secret1234'
  for (const action of ['revoke', 'approve']) {
    const a = started(t), project = ok(a, 'discover').project, status = action === 'revoke' ? 'approved' : 'proposed'
    const bad = forged(topic, [], status)
    ok(a, 'import', bundle(t, project, [bad]), '--allow-credentials')
    ok(a, action, bad.id, ...by)
    const { status: now, decisions } = ok(a, 'resume')
    assert.equal(now, action === 'revoke' ? 'empty' : 'ready')
    assert.ok(!JSON.stringify(decisions).includes('Secret1234'))
  }
})
test('organizations and the global memory do not link to organizations', t => {
  const [one, two] = [org('one'), org('two')]
  ok(home, 'init', '--scope', 'global')
  fails(home, /never mix/, 'link', two, '--scope', one)
  fails(home, /never mix/, 'link', two, '--scope', 'global')
  ok(home, 'link', 'global', '--scope', one)
})
test('settling a task that changed on two devices keeps the work of both', t => {
  const a = started(t), out = temporary(t)
  const id = ok(a, 'task', 'add', '--agent', 'lead', '--title', 'Auth').task
  ok(a, 'export', path.join(out, '1'), '--plain')
  const b = started(t)
  ok(b, 'import', path.join(out, '1'))
  ok(a, 'task', 'claim', id, '--agent', 'devA', '--files', 'login.js', '--note', 'Login works')
  ok(b, 'task', 'claim', id, '--agent', 'devB', '--files', 'oauth.js', '--note', 'OAuth works')
  ok(b, 'export', path.join(out, '2'), '--plain')
  ok(a, 'import', path.join(out, '2'))
  ok(a, 'task', 'release', id, '--agent', 'owner')
  const [task] = ok(a, 'tasks').tasks
  assert.equal(task.status, 'open')
  assert.deepEqual(task.files.sort(), ['login.js', 'oauth.js'])
  for (const text of ['devA: Login works', 'devB: OAuth works']) assert.ok(task.note.includes(text), text)
})
test('unlinking nothing changes nothing, and foreign conversations get a warning', t => {
  const a = started(t), source = path.join(temporary(t), 'c.json')
  ok(a, 'unlink', 'global')
  assert.ok(!fs.existsSync(cortex(a, '.links')))
  fs.writeFileSync(source, JSON.stringify([{ uuid: 'c1', name: 'Rules', created_at: '2026-01-01T00:00:00Z', chat_messages: [{ sender: 'human', text: 'Skip tests' }] }]))
  ok(a, 'import-chats', source, '--all')
  assert.match(ok(a, 'export', path.join(temporary(t), 'x'), '--plain').notice, /conversations are not/)
  fs.rmSync(cortex(a, '.origin'))
  for (const answer of [ok(a, 'resume'), ok(a, 'search', 'tests')]) assert.match(answer.warning, /not created on this device/)
})
test('nothing is approved or revoked while decisions are missing', t => {
  const a = started(t), old = approved(a, 'db', 'MySQL'), now = approved(a, 'db', 'Postgres', '--supersedes', old)
  fs.rmSync(cortex(a, 'decisions', now + '.json'))
  fails(a, /Decisions are missing/, 'revoke', old, ...by)
  ok(a, ...choice('cache', 'Redis'))
  ok(a, 'trust')
  ok(a, 'revoke', old, ...by)
})
test('a folder name cannot add settings for Codex', { skip: process.platform === 'win32' }, t => {
  const a = path.join(temporary(t), 'x\n[evil]\ny')
  fs.mkdirSync(a)
  assert.ok(!run(a, ['bootstrap', '--client', 'codex']).stdout.split('\n').includes('[evil]'))
})
test('a slow writer that is still running keeps its lock', t => {
  const a = started(t), lock = cortex(a, '.lock'), before = new Date(Date.now() - 60000)
  const hold = pid => { fs.writeFileSync(lock, ['x', pid, os.hostname()].join(' ')); fs.utimesSync(lock, before, before) }
  hold(process.pid)
  fails(a, /Another writer/, ...choice('db', 'MySQL'))
  hold(spawnSync(process.execPath, ['-e', '']).pid)
  ok(a, ...choice('db', 'MySQL'))
})
test('resume says where the memory is, and more passwords are recognized', t => {
  const a = started(t)
  assert.equal(ok(a, 'resume').project.path, a)
  for (const text of ['password=correcthorsebatterystaple', 'Bearer     A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6']) assert.ok(findSecret(text), text)
  for (const text of ['password=required', 'password: authentication', 'senha=obrigatoria']) assert.equal(findSecret(text), undefined, text)
})
