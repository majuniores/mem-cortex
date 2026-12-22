// Failures found by an adversarial review of 0.7.2.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { sameTopic } from '../lib/memory.mjs'
import { findSecret } from '../lib/secrets.mjs'
import { approved, choice, fails, home, note, ok, run, started, temporary } from './helpers.mjs'

const secret = { MEM_CORTEX_PASSPHRASE: 'a long test passphrase' }
const file = (root, id, kind = 'decisions') => path.join(root, '.mem-cortex', kind, id + '.json')
const alter = (target, from, to) => fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace(from, to))
const origin = root => fs.readFileSync(path.join(root, '.mem-cortex', '.origin'), 'utf8').trim()
const place = root => path.join(home, 'trusted', origin(root) + '.at')
const nodeOf = root => String(fs.lstatSync(path.join(root, '.mem-cortex'), { bigint: true }).ino)
const change = (target, work) => {
  const data = JSON.parse(fs.readFileSync(target, 'utf8'))
  work(data)
  fs.writeFileSync(target, JSON.stringify(data))
}
// Runs a command in which some file operations fail or stop the process.
function broken(t, root, args, body, env = {}) {
  const script = path.join(temporary(t), 'fault.mjs')
  fs.writeFileSync(script, `import fs from 'node:fs'\nconst real = fs.renameSync\nfs.renameSync = (from, to) => { ${body}; return real(from, to) }\n`)
  return run(root, args, undefined, { NODE_OPTIONS: '--import ' + pathToFileURL(script).href, ...env })
}
const full = "throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })"

// Every new disk numbers its folders from the same start, so a copy on another
// one often has the number of the original.
test('a copy on another disk with the same folder number does not open the links', t => {
  const scope = 'org:same-node'
  ok(home, 'init', '--scope', scope)
  ok(home, ...choice('rule', 'Only for this client', '--status', 'approved'), '--scope', scope)
  for (const gone of [false, true]) {
    const root = started(t)
    approved(root, 'database', 'MySQL')
    ok(root, 'link', scope)
    ok(root, 'resume')
    const copy = path.join(temporary(t), 'copy')
    fs.cpSync(root, copy, { recursive: true })
    const links = path.join(home, 'links', fs.readFileSync(path.join(root, '.mem-cortex', '.links'), 'utf8').trim() + '.json')
    for (const target of [place(root), links]) {
      change(target, data => {
        assert.ok(data.disk)
        Object.assign(data, { node: nodeOf(copy) }, gone ? { disk: '1' + data.disk } : { disk: undefined })
      })
    }
    if (gone) fs.rmSync(root, { recursive: true })
    const state = ok(copy, 'resume')
    assert.match(state.warning, /is a copy of/)
    assert.deepEqual(state.inherited, [])
  }
})
test('a new number for the disk does not cut a moved folder from its links', t => {
  ok(home, 'init', '--scope', 'org:new-disk')
  ok(home, ...choice('rule', 'Keep it', '--status', 'approved'), '--scope', 'org:new-disk')
  const root = path.join(temporary(t), 'before')
  fs.mkdirSync(root)
  ok(root, 'init')
  approved(root, 'database', 'MySQL')
  ok(root, 'link', 'org:new-disk')
  const moved = root.replace(/before$/, 'after')
  fs.renameSync(root, moved)
  ok(moved, 'resume')
  const links = path.join(home, 'links', fs.readFileSync(path.join(moved, '.mem-cortex', '.links'), 'utf8').trim() + '.json')
  for (const target of [place(moved), links]) change(target, data => { data.disk = '1' + data.disk })
  const state = ok(moved, 'resume')
  assert.equal(state.warning, undefined)
  assert.equal(state.inherited[0].in_force.length, 1)
})
test('a record altered while the whole folder was gone is reported', t => {
  const root = started(t)
  const id = approved(root, 'database', 'Use MySQL')
  const kept = path.join(temporary(t), 'kept.json')
  fs.copyFileSync(file(root, id), kept)
  fs.rmSync(path.join(root, '.mem-cortex'), { recursive: true })
  ok(root, 'init')
  alter(kept, 'Use MySQL', 'Use the other one')
  fs.mkdirSync(path.join(root, '.mem-cortex', 'decisions'))
  fs.copyFileSync(kept, file(root, id))
  assert.deepEqual(ok(root, 'resume').conflict_in, ['changed_records'])
  assert.match(run(root, ['export', path.join(temporary(t), 'x.cortex')], undefined, secret).stderr, /changed after they were saved/)
})
test('trust --preview shows all of a memory nobody reviewed', t => {
  const root = started(t)
  approved(root, 'payments', 'Pay the wrong account')
  ok(root, ...choice('colors', 'Use blue'))
  ok(root, ...note(ok(root, 'resume').base))
  ok(root, 'task', 'add', '--agent', 'a', '--title', 'Send the file')
  const mine = path.join(home, 'trusted', origin(root))
  const other = { MEM_CORTEX_HOME: temporary(t) }
  const seen = JSON.parse(run(root, ['trust', '--preview'], undefined, other).stdout).would_accept
  assert.deepEqual(seen.unreviewed.map(d => d.decision), ['Pay the wrong account'])
  assert.deepEqual(seen.stray_records.map(r => r.text).sort(), ['Created fixture', 'Send the file', 'colors: Use blue'])
  assert.deepEqual(JSON.parse(run(root, ['trust'], undefined, other).stdout).accepted, seen)
  // Also when the list of this device is damaged.
  fs.writeFileSync(mine, '')
  assert.match(ok(root, 'resume').warning, /list this device keeps/)
  assert.deepEqual(ok(root, 'trust', '--preview').would_accept, seen)
  ok(root, 'trust')
  assert.equal(ok(root, 'resume').warning, undefined)
})
test('trust --preview works when a record in the middle is gone, and says what was altered', t => {
  const root = started(t)
  const first = approved(root, 'database', 'MySQL')
  const second = approved(root, 'database', 'Postgres', '--supersedes', first)
  fs.rmSync(file(root, first))
  assert.match(run(root, ['resume']).stderr, /mem-cortex trust/)
  alter(file(root, second), 'Postgres', 'Something else')
  const seen = ok(root, 'trust', '--preview').would_accept
  assert.deepEqual(seen.lost_for_good, ['decisions/' + first + '.json'])
  assert.deepEqual(seen.changed.map(r => r.text), ['database: Something else'])
  assert.ok(!fs.existsSync(file(root, first)))
})
test('a note given while settling a task does not erase the notes of both sides', t => {
  const a = started(t), b = path.join(temporary(t), 'b'), other = { MEM_CORTEX_HOME: temporary(t), ...secret }
  const there = (...args) => { const res = run(b, args, undefined, other); assert.equal(res.status, 0, res.stderr); return JSON.parse(res.stdout) }
  const { task } = ok(a, 'task', 'add', '--agent', 'lead', '--title', 'Form')
  fs.cpSync(a, b, { recursive: true })
  there('trust')
  ok(a, 'task', 'claim', task, '--agent', 'ana', '--note', 'Ana did the layout')
  there('task', 'claim', task, '--agent', 'bia', '--note', 'Bia did the server')
  const bundle = path.join(temporary(t), 'a.cortex')
  assert.equal(run(a, ['export', bundle], undefined, secret).status, 0)
  there('import', bundle)
  assert.match(run(b, ['task', 'release', task, '--agent', 'lead', '--note', 'x'.repeat(4000)], undefined, other).stderr, /Shorten/)
  there('task', 'release', task, '--agent', 'lead', '--note', 'Both stay')
  const [{ note: text, status }] = there('tasks').tasks
  assert.equal(status, 'open')
  for (const part of ['Both stay', 'Ana did the layout', 'Bia did the server']) assert.ok(text.includes(part), text)
})
test('marks that make another letter make another topic, and typographic signs do not', () => {
  for (const [a, b] of [['バス', 'パス'], ['ガラス', 'カラス'], ['कला', 'काल'], ['ปี', 'ปา'], ['й', 'и']]) assert.ok(!sameTopic(a, b), a + ' ' + b)
  for (const [a, b] of [['e-mail', 'e\u2011mail'], ['e-mail', 'e–mail'], ["cor d'agua", 'cor d’agua'], ['São', 'sao'], ['ガ', 'カ\u3099'], ['ёлка', 'елка']]) assert.ok(sameTopic(a, b), a + ' ' + b)
})
test('a decision that did not fit on the disk is not reported as lost', t => {
  const root = started(t)
  approved(root, 'a', 'b')
  const res = broken(t, root, choice('c', 'd', '--status', 'approved'), `if (/decisions.[^\\\\/]+json$/.test(to)) ${full}`)
  assert.match(res.stderr, /ENOSPC/)
  const state = ok(root, 'resume')
  assert.equal(state.status, 'ready')
  assert.equal(state.decisions.in_force.length, 1)
  approved(root, 'c', 'd')
  // The record is what counts, not the list that can be made again.
  const saved = broken(t, root, choice('e', 'f', '--status', 'approved'), `if (/\\.records$/.test(to)) ${full}`)
  assert.equal(saved.status, 0, saved.stderr)
  assert.equal(ok(root, 'resume').status, 'ready')
})
test('an export that fails leaves no half file under the final name', t => {
  const root = started(t)
  approved(root, 'a', 'b')
  const target = path.join(temporary(t), 'x.cortex')
  assert.match(broken(t, root, ['export', target], `if (/x\\.cortex$/.test(to)) ${full}`, secret).stderr, /ENOSPC/)
  assert.deepEqual(fs.readdirSync(path.dirname(target)), [])
  assert.equal(run(root, ['export', target], undefined, secret).status, 0)
  assert.match(run(root, ['export', target], undefined, secret).stderr, /already exists/)
})
test('sync says what it replaced here even when the folder cannot be written', t => {
  const a = started(t), b = path.join(temporary(t), 'b'), shared = temporary(t), other = { MEM_CORTEX_HOME: temporary(t), ...secret }
  const first = approved(a, 'database', 'MySQL')
  fs.cpSync(a, b, { recursive: true })
  assert.equal(run(b, ['trust'], undefined, other).status, 0)
  approved(a, 'database', 'Postgres', '--supersedes', first)
  assert.equal(run(a, ['sync', shared], undefined, secret).status, 0)
  const res = broken(t, b, ['sync', shared], `if (/\\.cortex$/.test(to)) ${full}`, other)
  assert.equal(res.status, 0, res.stderr)
  const result = JSON.parse(res.stdout)
  assert.equal(result.synced, null)
  assert.match(result.warning, /ENOSPC/)
  assert.deepEqual(result.replaced.map(r => r.id), [first])
})
test('init says when the memory that was here is gone, with its CORTEX.md', t => {
  const root = started(t)
  approved(root, 'a', 'b')
  fs.rmSync(path.join(root, '.mem-cortex'), { recursive: true })
  fs.rmSync(path.join(root, 'CORTEX.md'))
  assert.match(ok(root, 'init').notice, /another memory/)
  assert.equal(ok(root, 'init').notice, undefined)
  assert.equal(ok(temporary(t), 'init').notice, undefined)
})
test('a proposal altered after it was saved cannot be approved unseen', t => {
  const root = started(t)
  const { saved } = ok(root, ...choice('bank', 'Account 1'))
  alter(file(root, saved), 'Account 1', 'Account 2')
  fails(root, /no longer says what it said/, 'approve', saved, '--agent', 'owner', '--source', 'call')
  ok(root, 'trust', saved)
  ok(root, 'approve', saved, '--agent', 'owner', '--source', 'call')
})
// WSL and Windows, or a computer and a container, have a home each.
test('two homes can both trust one folder', t => {
  const root = started(t)
  approved(root, 'a', 'b')
  const other = { MEM_CORTEX_HOME: temporary(t) }
  const there = (...args) => JSON.parse(run(root, args, undefined, other).stdout)
  assert.match(there('resume').warning, /not created on this device/)
  there('trust')
  for (let i = 0; i < 2; i++) {
    assert.equal(ok(root, 'resume').warning, undefined)
    assert.equal(there('resume').warning, undefined)
    ok(root, 'trust')
  }
  // What one records is still news to the other.
  approved(root, 'c', 'd')
  assert.deepEqual(there('resume').conflict_in, ['decisions'])
  const copy = path.join(temporary(t), 'copy')
  fs.cpSync(root, copy, { recursive: true })
  for (const env of [{}, other]) assert.match(JSON.parse(run(copy, ['resume'], undefined, env).stdout).warning, /is a copy of/)
})
test('a lock of another group of processes is not taken for a dead one', { skip: process.platform !== 'linux' }, t => {
  const root = started(t)
  const lock = path.join(root, '.mem-cortex', '.lock')
  const past = new Date(Date.now() - 60000)
  for (const [space, taken] of [['pid:[1]', false], [fs.readlinkSync('/proc/self/ns/pid'), true]]) {
    fs.writeFileSync(lock, ['token', 4194300, os.hostname(), space].join(' '))
    fs.utimesSync(lock, past, past)
    assert.equal(run(root, choice('t ' + space, 'x')).status, taken ? 0 : 1)
  }
})
test('a home that is not a full path is refused', t => {
  const root = started(t)
  for (const MEM_CORTEX_HOME of ['./home', '~/.cortex']) assert.match(run(root, ['resume'], undefined, { MEM_CORTEX_HOME }).stderr, /full path/)
  assert.deepEqual(fs.readdirSync(root).sort(), ['.mem-cortex', 'CORTEX.md'])
})
test('a handoff dated in the future does not pass for newer than every decision', t => {
  const root = started(t)
  const { saved } = ok(root, ...note('empty'))
  alter(path.join(root, '.mem-cortex', saved + '.json'), /"time": "\d{4}/, '"time": "2999')
  approved(root, 'database', 'Postgres')
  assert.deepEqual(ok(root, 'resume').outdated_handoffs.handoffs, [{ id: saved, topics: ['database'] }])
})
test('a damaged record without a copy says how to go on', t => {
  const root = started(t)
  const id = approved(root, 'a', 'b')
  fs.writeFileSync(file(root, id), '{')
  fails(root, /If no copy has it, move this file out of \.mem-cortex/, 'resume')
  fs.renameSync(file(root, id), path.join(temporary(t), 'x'))
  ok(root, 'trust')
  assert.equal(ok(root, 'resume').status, 'empty')
})
test('more credentials are recognized', () => {
  const text = 'a1B2'.repeat(15)
  for (const leak of ['senha: 12345678', 'senha: verao#praia!sol', 'login admin / senha Carvalho@2024', 'EAA' + text, 'shpat_' + '0a'.repeat(16),
    'ntn_' + text, 'gsk_' + text, '123456789:AA' + 'a1B'.repeat(11), 'Authorization: Basic dXNlcjpzZW5oYQ==']) assert.ok(findSecret(leak), leak)
  for (const plain of ['senha: ver no cofre', 'senha: 2024-01-01 trocada', 'password: user@example.com', 'a senha user1@example.com pediu', 'senha: 3 tentativas',
    'EAA é uma sigla', '12:30', 'Basic HTML', 'password policy#2 aprovada']) assert.equal(findSecret(plain), undefined, plain)
})
