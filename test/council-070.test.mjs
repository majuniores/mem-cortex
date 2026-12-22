// Regressions for what the review council found in 0.7.0.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { findSecret } from '../lib/secrets.mjs'
import { approved, choice, cli, fails, home, ok, run, started, temporary } from './helpers.mjs'

const by = ['--agent', 'owner', '--source', 'Call']
const cortex = (root, ...parts) => path.join(root, '.mem-cortex', ...parts)
const file = (root, id) => cortex(root, 'decisions', id + '.json')
const rules = root => ok(root, 'resume').decisions.in_force.map(r => r.decision).sort()
const inherited = root => ok(root, 'resume').inherited.flatMap(s => s.in_force.map(r => r.decision))
const copy = (from, to) => { fs.cpSync(from, to, { recursive: true }); return to }
const swap = (root, saved) => {
  fs.rmSync(cortex(root), { recursive: true })
  copy(saved, cortex(root))
}
const entry = root => path.join(home, 'trusted', fs.readFileSync(cortex(root, '.origin'), 'utf8').trim())
const missing = root => assert.deepEqual(ok(root, 'resume').conflict_in, ['missing_records'])
const org = (topic, decision) => {
  const scope = 'org:c' + randomUUID().slice(0, 8)
  ok(home, 'init', '--scope', scope)
  return { scope, id: ok(home, ...choice(topic, decision, '--status', 'approved', '--scope', scope)).saved, root: path.join(home, 'orgs', scope.slice(4)) }
}
// Kills the command right after it renames a file whose path matches.
const crash = (t, root, pattern, ...args) => {
  const hook = path.join(temporary(t), 'cut.cjs')
  fs.writeFileSync(hook, `const fs = require('node:fs'), rename = fs.renameSync
fs.renameSync = (from, to) => { rename(from, to); if (${pattern}.test(to)) process.kill(process.pid, 'SIGKILL') }`)
  const res = spawnSync(process.execPath, ['--require', hook, cli, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, MEM_CORTEX_HOME: home } })
  assert.notEqual(res.status, 0, res.stdout)
  fs.rmSync(cortex(root, '.lock'), { force: true })
}

test('a copy made after the original moved neither uses nor changes its links', t => {
  const { scope } = org('price', 'private'), parent = temporary(t)
  const old = path.join(parent, 'old'), moved = path.join(parent, 'moved')
  fs.mkdirSync(old)
  ok(old, 'init')
  ok(old, 'link', scope)
  approved(old, 'db', 'MySQL')
  fs.renameSync(old, moved)
  assert.deepEqual(inherited(moved), ['private'])
  const twin = copy(moved, path.join(parent, 'twin'))
  assert.deepEqual(inherited(twin), [])
  assert.match(ok(twin, 'resume').warning, /is a copy of/)
  fails(twin, /is a copy of another/, 'export', path.join(parent, 'x'), '--plain')
  ok(twin, 'unlink', scope)
  assert.equal(ok(moved, 'links').links.length, 1)
})
test('a copy that nobody could compare with the moved original is still a copy', t => {
  const parent = temporary(t), old = path.join(parent, 'old'), moved = path.join(parent, 'moved')
  fs.mkdirSync(old)
  ok(old, 'init')
  approved(old, 'db', 'MySQL')
  fs.renameSync(old, moved)
  const twin = copy(moved, path.join(parent, 'twin'))
  assert.match(ok(twin, 'resume').warning, /is a copy of/)
  assert.equal(ok(moved, 'resume').warning, undefined)
})
test('a link made in a copy survives its review', t => {
  const one = org('a', 'one').scope, two = org('a', 'two').scope, a = started(t)
  ok(a, 'link', one)
  const twin = copy(a, path.join(temporary(t), 'twin'))
  ok(twin, 'link', two)
  ok(twin, 'trust')
  assert.deepEqual(ok(twin, 'links').links, [{ scope: two }])
  assert.deepEqual(ok(a, 'links').links, [{ scope: one }])
})
test('losing the notes is noticed after a move and after a new identity', t => {
  const parent = temporary(t), old = path.join(parent, 'old'), moved = path.join(parent, 'moved'), renewed = started(t)
  fs.mkdirSync(old)
  ok(old, 'init')
  approved(old, 'db', 'MySQL')
  fs.renameSync(old, moved)
  approved(renewed, 'db', 'MySQL')
  ok(renewed, 'init', '--new-identity')
  for (const root of [moved, renewed]) {
    fs.rmSync(cortex(root), { recursive: true })
    missing(root)
  }
})
test('an old copy of a shared memory does not bring a replaced decision back', t => {
  const { scope, id, root } = org('db', 'MySQL'), saved = copy(cortex(root), path.join(temporary(t), 'saved')), a = started(t)
  ok(home, ...choice('db', 'Postgres', '--status', 'approved', '--supersedes', id, '--scope', scope))
  ok(home, 'trust', '--scope', scope)
  ok(a, 'link', scope)
  swap(root, saved)
  assert.deepEqual(ok(a, 'resume').conflict_in, ['inherited'])
  fails(home, /trust before sharing/, 'export', path.join(temporary(t), 'x'), '--plain', '--scope', scope)
})
test('an interrupted trust does not hide a later restore', t => {
  const a = started(t), id = approved(a, 'db', 'MySQL'), saved = copy(cortex(a), path.join(temporary(t), 'saved'))
  crash(t, a, /\.origin$/, 'trust')
  ok(a, ...choice('db', 'Postgres', '--status', 'approved', '--supersedes', id))
  swap(a, saved)
  missing(a)
})
test('an interrupted new identity does not keep the links', t => {
  const { scope } = org('db', 'MySQL'), a = started(t)
  ok(a, 'link', scope)
  const before = ok(a, 'discover').project
  crash(t, a, /CORTEX\.md$/, 'init', '--new-identity')
  assert.notEqual(ok(a, 'discover').project, before)
  assert.deepEqual(inherited(a), [])
})
test('an empty or incomplete list of records is not taken for an earlier version', t => {
  const a = started(t)
  approved(a, 'db', 'MySQL')
  for (const text of ['', '{', '{"version":1}']) {
    fs.writeFileSync(entry(a), text)
    missing(a)
  }
  ok(a, 'trust')
  assert.equal(ok(a, 'resume').status, 'ready')
})
test('a record that says something else is reported, and import restores it', t => {
  const a = started(t), id = approved(a, 'db', 'MySQL'), backup = path.join(temporary(t), 'x')
  ok(a, 'export', backup, '--plain')
  fs.writeFileSync(file(a, id), fs.readFileSync(file(a, id), 'utf8').replace('MySQL', 'MySQ1'))
  assert.deepEqual(ok(a, 'resume').conflict_in, ['changed_records'])
  fails(a, /changed after they were saved/, 'export', backup + '2', '--plain')
  assert.deepEqual(ok(a, 'import', backup).repaired, [id + '.json'])
  assert.deepEqual([rules(a), ok(a, 'resume').status], [['MySQL'], 'ready'])
})
test('a decision is not confirmed when the home cannot note it', t => {
  const a = started(t), id = approved(a, 'db', 'MySQL')
  const hook = path.join(temporary(t), 'deny.cjs')
  fs.writeFileSync(hook, `const fs = require('node:fs'), write = fs.writeFileSync
fs.writeFileSync = (to, ...rest) => { if (String(to).includes('trusted')) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return write(to, ...rest) }`)
  const denied = (...args) => spawnSync(process.execPath, ['--require', hook, cli, ...args], { cwd: a, encoding: 'utf8', env: { ...process.env, MEM_CORTEX_HOME: home } })
  assert.match(denied('revoke', id, ...by).stderr, /Nothing was saved/)
  assert.deepEqual([rules(a), ok(a, 'resume').status], [['MySQL'], 'ready'])
  assert.match(JSON.parse(denied('task', 'add', '--agent', 'x', '--title', 'y').stdout).warning, /cannot note/)
})
test('sync refuses before it changes anything', t => {
  const a = started(t), b = started(t), shared = temporary(t), base = path.join(temporary(t), 'x'), id = approved(a, 'db', 'MySQL')
  ok(a, 'export', base, '--plain')
  ok(b, 'import', base)
  ok(b, ...choice('db', 'Postgres', '--status', 'approved', '--supersedes', id))
  ok(b, 'sync', shared, '--plain')
  const stray = { ...JSON.parse(fs.readFileSync(file(a, id))), id: randomUUID(), topic: 'language' }
  fs.writeFileSync(file(a, stray.id), JSON.stringify(stray))
  fails(a, /not recorded or imported/, 'sync', shared, '--plain')
  assert.ok(rules(a).every(rule => rule === 'MySQL'))
  // One decision can be accepted without accepting the rest.
  assert.deepEqual(ok(a, 'trust', stray.id).accepted.map(d => d.id), [stray.id])
  assert.deepEqual(ok(a, 'sync', shared, '--plain').replaced.map(d => d.id), [id])
})
test('an import that resumes still reports what changed', t => {
  const a = started(t), id = approved(a, 'db', 'MySQL'), base = path.join(temporary(t), 'x'), shared = temporary(t)
  ok(a, 'export', base, '--plain')
  ok(a, ...choice('db', 'Postgres', '--status', 'approved', '--supersedes', id))
  const { synced } = ok(a, 'sync', shared, '--plain')
  for (const args of [['import', synced], ['sync', shared, '--plain']]) {
    const b = started(t)
    ok(b, 'import', base)
    crash(t, b, /decisions.[^/\\]*\.json$/, ...args)
    fs.rmSync(path.join(shared, '.lock'), { force: true })
    fails(b, /interrupted/, 'resume')
    const result = ok(b, ...args)
    assert.deepEqual(result.replaced.map(d => d.decision), ['MySQL'])
    assert.deepEqual(result.new_decisions.map(d => d.decision), ['Postgres'])
  }
})
test('an empty memory leaves no file that another project could claim', t => {
  const a = started(t), shared = temporary(t)
  assert.equal(ok(a, 'sync', shared, '--plain').synced, null)
  assert.deepEqual(fs.readdirSync(shared), [])
})
test('a record lost in the middle of a history can be accepted, and gives way if it returns', t => {
  const a = started(t), backup = path.join(temporary(t), 'x'), one = approved(a, 'db', 'MySQL')
  const two = ok(a, ...choice('db', 'Postgres', '--status', 'approved', '--supersedes', one)).saved
  const three = ok(a, ...choice('db', 'SQLite', '--status', 'approved', '--supersedes', two)).saved
  approved(a, 'language', 'PT')
  ok(a, 'export', backup, '--plain')
  fs.rmSync(file(a, two))
  fails(a, /is missing, but another one names it/, 'resume')
  const result = ok(a, 'trust')
  assert.deepEqual(result.accepted.lost_for_good, ['decisions/' + two + '.json'])
  // What it had replaced must not come back unnoticed.
  assert.deepEqual(ok(a, 'resume').decisions.conflicts.map(group => group.sort()), [[one, three].sort()])
  ok(a, 'import', backup)
  assert.deepEqual([rules(a), ok(a, 'resume').status], [['PT', 'SQLite'], 'ready'])
})
test('lost tasks and handoffs can be accepted too', t => {
  const a = started(t), { task } = ok(a, 'task', 'add', '--agent', 'x', '--title', 'y')
  ok(a, 'task', 'claim', task, '--agent', 'x')
  ok(a, 'task', 'add', '--agent', 'x', '--title', 'z', '--depends', task)
  const hand = base => ok(a, 'handoff', '--base', base, '--agent', 'x', '--goal', 'g', '--done', 'd', '--next', 'n')
  const first = hand('empty')
  hand(first.base)
  fs.rmSync(cortex(a, 'tasks', task + '.json'))
  fs.rmSync(cortex(a, first.saved + '.json'))
  assert.equal(ok(a, 'trust').accepted.lost_for_good.length, 2)
  assert.equal(ok(a, 'resume').status, 'ready')
  assert.equal(ok(a, 'tasks').tasks.length, 2)
})
test('trust shows what it accepts, before and after', t => {
  const a = started(t), id = approved(a, 'db', 'MySQL')
  const { saved } = ok(a, 'revoke', id, ...by)
  fs.rmSync(file(a, saved))
  assert.deepEqual(ok(a, 'trust', '--preview').would_accept, { missing: ['decisions/' + saved + '.json'] })
  missing(a)
  assert.deepEqual(ok(a, 'trust').accepted.missing, ['decisions/' + saved + '.json'])
})
test('a linked memory that is gone is a conflict, not a silent change of rules', t => {
  const { scope, root } = org('tax', '7'), a = started(t)
  ok(a, 'link', scope)
  fs.renameSync(root, root + '-gone')
  for (const command of ['resume', 'decisions', 'activity', 'tasks']) assert.match(ok(a, command).warning, /not on this device/)
  assert.deepEqual(ok(a, 'resume').conflict_in, ['inherited'])
})
test('every repair keeps the damaged version', t => {
  const a = started(t), id = approved(a, 'db', 'MySQL'), backup = path.join(temporary(t), 'x')
  ok(a, 'export', backup, '--plain')
  for (const text of ['part 1', 'part 2']) {
    fs.writeFileSync(file(a, id), text)
    ok(a, 'import', backup)
  }
  const kept = fs.readdirSync(cortex(a, 'decisions')).filter(name => name.endsWith('.damaged'))
  assert.deepEqual(kept.map(name => fs.readFileSync(cortex(a, 'decisions', name), 'utf8')).sort(), ['part 1', 'part 2'])
})
test('settling a task keeps a note only one side has, and two that do not fit together', t => {
  for (const [mine, theirs] of [['Check taxes', null], ['a'.repeat(4000), 'b'.repeat(4000)]]) {
    const a = started(t), b = started(t), dir = temporary(t), { task } = ok(a, 'task', 'add', '--agent', 'x', '--title', 'y')
    ok(a, 'export', path.join(dir, '1'), '--plain')
    ok(b, 'import', path.join(dir, '1'))
    ok(a, 'task', 'claim', task, '--agent', 'A', '--note', mine)
    ok(b, 'task', 'claim', task, '--agent', 'B', ...(theirs ? ['--note', theirs] : []))
    ok(b, 'export', path.join(dir, '2'), '--plain')
    ok(a, 'import', path.join(dir, '2'))
    ok(a, 'task', 'release', task, '--agent', 'x')
    const { note } = ok(a, 'tasks').tasks[0]
    if (theirs) assert.match(note, /A: a+\.\.\. \(all of it in tasks\/.+\.json\)/)
    else assert.equal(note, mine)
  }
})
test('topics that look the same conflict here, but do not hide an inherited one', t => {
  const a = started(t), pay = '\u03a1\u0391\u03a5'
  approved(a, 'PAY', 'keep')
  fails(a, /already has a decision/, ...choice(pay, 'drop', '--status', 'approved'))
  const { scope } = org(pay, 'Greek')
  ok(home, ...choice('\u039d\u0391\u0399', 'yes', '--status', 'approved', '--scope', scope))
  approved(a, 'VAI', 'go')
  ok(a, 'link', scope)
  const [shared] = ok(a, 'resume').inherited
  assert.deepEqual([shared.in_force.length, shared.overridden, shared.similar_topics], [2, [], [pay]])
})
test('the name of a password manager is not a password', () => {
  for (const text of ['O gerenciador de senha \u00e9 KeePassXC', 'the password is BitWarden']) assert.equal(findSecret(text), undefined, text)
})
test('a lock held by another machine is not taken after half a minute', async t => {
  const { withLock } = await import('../lib/store.mjs')
  const dir = temporary(t), lock = path.join(dir, '.lock')
  const held = (host, seconds) => {
    fs.writeFileSync(lock, [randomUUID(), 2 ** 22 + 1, host].join(' '))
    const then = new Date(Date.now() - seconds * 1000)
    fs.utimesSync(lock, then, then)
  }
  held(os.hostname() + '-container', 35)
  assert.throws(() => withLock(dir, () => {}), /Another writer/)
  held(os.hostname() + '-container', 700)
  assert.equal(withLock(dir, () => 1), 1)
})
test('a shared memory behind a link cannot carry rules between organizations', t => {
  const two = org('secret', 'private').scope, outside = temporary(t)
  for (const [place, scope] of [['orgs/linked', 'org:linked'], ['global', 'global']]) {
    const own = temporary(t), env = { MEM_CORTEX_HOME: own }
    fs.mkdirSync(path.join(own, 'orgs'))
    fs.symlinkSync(outside, path.join(own, place), 'junction')
    assert.match(run(own, ['init', '--scope', scope], undefined, env).stderr, /is a link to/)
    // One that was there before.
    if (!fs.existsSync(path.join(outside, 'CORTEX.md'))) ok(outside, 'init')
    for (const args of [['resume'], ['link', two]]) assert.match(run(own, [...args, '--scope', scope], undefined, env).stderr, /is a link to/)
  }
})
test('a shared memory from elsewhere is announced and not shared', t => {
  const { scope, root } = org('db', 'MySQL'), other = temporary(t), a = started(t)
  const env = { MEM_CORTEX_HOME: other }
  copy(root, path.join(other, 'orgs', scope.slice(4)))
  const there = (...args) => run(a, args, undefined, env)
  assert.match(JSON.parse(there('resume', '--scope', scope).stdout).warning, /not created on this device/)
  assert.match(there('export', path.join(other, 'x'), '--plain', '--scope', scope).stderr, /trust/)
  there('link', scope)
  assert.deepEqual(JSON.parse(there('resume').stdout).conflict_in, ['inherited'])
  there('trust', '--scope', scope)
  assert.equal(JSON.parse(there('resume').stdout).warning, undefined)
})
test('tasks, handoffs and proposals that came some other way are announced and not shared', t => {
  const a = started(t), out = path.join(temporary(t), 'x')
  const { task } = ok(a, 'task', 'add', '--agent', 'x', '--title', 'y'), { saved } = ok(a, ...choice('db', 'MySQL'))
  const hand = ok(a, 'handoff', '--base', 'empty', '--agent', 'x', '--goal', 'g', '--done', 'd', '--next', 'n').saved
  const ids = [['tasks', task], ['decisions', saved], ['', hand]].map(([dir, id]) => {
    const fake = randomUUID(), text = fs.readFileSync(cortex(a, dir, id + '.json'), 'utf8')
    fs.writeFileSync(cortex(a, dir, fake + '.json'), text.replaceAll(id, fake))
    return fake
  })
  const { warning } = ok(a, 'tasks')
  for (const id of ids) assert.ok(warning.includes(id))
  fails(a, /not recorded or imported/, 'export', out, '--plain')
  ok(a, 'trust', ids.join(','))
  assert.equal(ok(a, 'tasks').warning, undefined)
  ok(a, 'export', out, '--plain')
})
test('losing the notes is noticed without a project identity', t => {
  const a = started(t), marker = path.join(a, 'CORTEX.md')
  fs.writeFileSync(marker, fs.readFileSync(marker, 'utf8').replace(/<!-- project.*\n/, ''))
  approved(a, 'db', 'MySQL')
  fs.rmSync(cortex(a), { recursive: true })
  ok(a, 'init')
  missing(a)
})
test('a control character does not make another topic', async () => {
  const { topicKey } = await import('../lib/store.mjs')
  assert.equal(topicKey('data\u0007base'), 'database')
  assert.equal(topicKey('data\tbase'), 'data base')
  assert.equal(topicKey('e\u03a7port'), 'export')
  assert.notEqual(topicKey('\u0441\u043e\u0440'), topicKey('cop'))
})
test('settling a task names a repeated note once and explains files that do not fit', t => {
  const a = started(t), dir = temporary(t), { task } = ok(a, 'task', 'add', '--agent', 'x', '--title', 'y')
  ok(a, 'export', path.join(dir, '0'), '--plain')
  for (const [name, note] of [['B', 'same'], ['C', 'same'], ['D', 'other']]) {
    const b = started(t)
    ok(b, 'import', path.join(dir, '0'))
    ok(b, 'task', 'claim', task, '--agent', name, '--note', note, '--files', name.repeat(1500))
    ok(b, 'export', path.join(dir, name), '--plain')
    ok(a, 'import', path.join(dir, name))
  }
  fails(a, /with --files/, 'task', 'release', task, '--agent', 'x')
  ok(a, 'task', 'release', task, '--agent', 'x', '--files', 'main.js')
  const { note } = ok(a, 'tasks').tasks[0]
  assert.equal(note.match(/same/g).length, 1)
  assert.match(note, /(B, C|C, B): same/)
  assert.match(note, /D: other/)
})
test('a lock is kept when its clock is ahead or it cannot be read, and only one process removes a stale one', async t => {
  const { withLock } = await import('../lib/store.mjs')
  const dir = temporary(t), lock = path.join(dir, '.lock')
  const held = (pid, seconds) => {
    fs.writeFileSync(lock, [randomUUID(), pid, os.hostname()].join(' '))
    const then = new Date(Date.now() - seconds * 1000)
    fs.utimesSync(lock, then, then)
  }
  held(process.pid, -700)
  assert.throws(() => withLock(dir, () => {}), /Another writer/)
  held(2 ** 22 + 1, 40)
  fs.writeFileSync(lock + '.takeover', '')
  assert.throws(() => withLock(dir, () => {}), /Another writer/)
  fs.rmSync(lock + '.takeover')
  assert.equal(withLock(dir, () => 1), 1)
  assert.deepEqual(fs.readdirSync(dir), [])
  held(process.pid, 40)
  const read = fs.readFileSync
  fs.readFileSync = (file, ...rest) => { if (file === lock) throw Object.assign(new Error('denied'), { code: 'EACCES' }); return read(file, ...rest) }
  try { assert.throws(() => withLock(dir, () => {}), /Another writer/) } finally { fs.readFileSync = read }
})
