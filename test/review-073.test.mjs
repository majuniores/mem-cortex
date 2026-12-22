import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { sameTopic } from '../lib/memory.mjs'
import { approved, choice, fails, home, ok, run, started, temporary } from './helpers.mjs'

const local = (root, ...names) => path.join(root, '.mem-cortex', ...names)
const token = (root, name) => fs.readFileSync(local(root, name), 'utf8').trim()
const entry = root => path.join(home, 'trusted', token(root, '.origin'))
const change = (file, edit) => {
  const data = JSON.parse(fs.readFileSync(file))
  edit(data)
  fs.writeFileSync(file, JSON.stringify(data))
}
function device(t) {
  const root = temporary(t)
  const env = { MEM_CORTEX_HOME: temporary(t) }
  return (...args) => {
    const result = run(root, args, undefined, env)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
}

test('a different path requires both disk and inode even when the original is unavailable', t => {
  const scope = 'org:legacy'
  ok(home, 'init', '--scope', scope)
  ok(home, ...choice('rule', 'original only', '--status', 'approved'), '--scope', scope)
  for (const mode of ['legacy', 'missing', 'backup']) {
    const root = started(t)
    approved(root, 'db', 'one')
    ok(root, 'link', scope)
    const copy = path.join(temporary(t), 'copy')
    fs.cpSync(root, copy, { recursive: true })
    const at = entry(root) + '.at'
    if (mode !== 'backup') change(entry(root), data => { delete data.node; delete data.disk })
    if (mode === 'legacy') {
      const link = path.join(home, 'links', token(root, '.links') + '.json')
      for (const file of [at, link]) change(file, data => {
        data.node = String(fs.lstatSync(local(copy), { bigint: true }).ino)
        delete data.disk
      })
    } else fs.rmSync(at)
    fs.renameSync(root, path.join(temporary(t), 'offline'))
    const state = ok(copy, 'resume')
    assert.match(state.warning, /is a copy of/)
    assert.deepEqual(state.inherited, [])
    fails(copy, /trust before sharing/, 'export', path.join(temporary(t), 'out'), '--plain')
    fails(copy, /trust before sharing/, 'sync', temporary(t), '--plain')
    ok(copy, 'trust')
    assert.deepEqual(ok(copy, 'links').links, [])
  }
})

test('a rename on the same disk survives a lost location cache', t => {
  const root = started(t)
  approved(root, 'db', 'one')
  fs.rmSync(entry(root) + '.at')
  const moved = path.join(temporary(t), 'moved')
  fs.renameSync(root, moved)
  assert.equal(ok(moved, 'resume').warning, undefined)
  assert.equal(JSON.parse(fs.readFileSync(entry(moved) + '.at')).path, moved)
})

test('trust refuses changes since preview and checks explicit revisions across sessions', t => {
  const root = started(t)
  const id = approved(root, 'db', 'one')
  const first = ok(root, 'trust', '--preview')
  change(local(root, 'decisions', id + '.json'), data => { data.decision = 'two' })
  fails(root, /changed since review/, 'trust')
  fails(root, /changed since review/, 'trust', id)
  const second = ok(root, 'trust', '--preview')
  assert.notEqual(second.revision, first.revision)
  fails(root, /changed since review/, 'trust', '--confirm', first.revision)
  assert.deepEqual(ok(root, 'resume').conflict_in, ['changed_records'])
  ok(root, 'trust', id, '--confirm', second.revision)
  assert.equal(ok(root, 'resume').status, 'ready')
})

test('a new record after preview requires another review', t => {
  const root = started(t)
  ok(root, 'trust', '--preview')
  ok(root, 'task', 'add', '--title', 'new', '--agent', 'a')
  fails(root, /changed since review/, 'trust')
  ok(root, 'trust', '--preview')
  ok(root, 'trust')
})

test('a failed import notice does not invent missing records', t => {
  const root = started(t)
  const other = device(t)
  const base = path.join(temporary(t), 'base'), updated = base + '.updated'
  approved(root, 'db', 'one')
  ok(root, 'export', base, '--plain')
  other('init')
  other('import', base)
  other(...choice('cache', 'two', '--status', 'approved'))
  other('export', updated, '--plain')
  const script = path.join(temporary(t), 'full.mjs')
  fs.writeFileSync(script, `import fs from 'node:fs'
const rename = fs.renameSync
fs.renameSync = (from, to) => {
  if (to.endsWith('.importing')) throw new Error('ENOSPC')
  return rename(from, to)
}`)
  const before = fs.readFileSync(entry(root), 'utf8')
  const result = run(root, ['import', updated], undefined, { NODE_OPTIONS: '--import ' + pathToFileURL(script).href })
  assert.match(result.stderr, /ENOSPC/)
  assert.equal(fs.readFileSync(entry(root), 'utf8'), before)
  assert.equal(ok(root, 'resume').status, 'ready')
  assert.equal(ok(root, 'import', updated).added.decisions, 1)
})

test('release with an extra note respects the limit for identical notes', t => {
  const root = started(t), other = device(t)
  const base = path.join(temporary(t), 'base'), updated = base + '.updated'
  const { task } = ok(root, 'task', 'add', '--agent', 'test', '--title', 'merge')
  ok(root, 'export', base, '--plain')
  other('init')
  other('import', base)
  const note = 'x'.repeat(4096)
  ok(root, 'task', 'claim', task, '--agent', 'a', '--note', note)
  other('task', 'claim', task, '--agent', 'b', '--note', note)
  other('export', updated, '--plain')
  ok(root, 'import', updated)
  ok(root, 'task', 'release', task, '--agent', 'qa', '--note', 'OK')
  const [result] = ok(root, 'tasks').tasks
  assert.match(result.note, /^qa: OK\nx+.*tasks\//)
  assert.ok(result.note.length <= 4096)
  const file = /tasks\/([\w-]+\.json)/.exec(result.note)[1]
  assert.equal(JSON.parse(fs.readFileSync(local(root, 'tasks', file))).note, note)
})

test('legacy topic splits remain visible until reviewed, without merging distinct letters', t => {
  assert.equal(sameTopic('ӥ', 'и'), false)
  assert.equal(sameTopic('Ӥ', 'и\u0308'), true)
  const root = started(t)
  const ids = ['и', 'й', 'ӥ'].map(topic => approved(root, topic, topic))
  assert.equal(ok(root, 'resume').warning, undefined)
  change(entry(root), data => { delete data.legacyTopics })
  ok(root, 'task', 'add', '--agent', 'a', '--title', 'unrelated')
  const result = ok(root, 'resume')
  assert.equal(result.decisions.in_force.length, 3)
  assert.match(result.warning, /Earlier rules grouped/)
  for (const id of ids) assert.ok(result.warning.includes(id))
  ok(root, 'trust', ids.join(','))
  assert.equal(ok(root, 'resume').warning, undefined)
})

test('revocation reports altered text without accepting it or allowing replacement', t => {
  const root = started(t)
  const id = approved(root, 'db', 'one')
  change(local(root, 'decisions', id + '.json'), data => { data.decision = 'two' })
  const args = ['revoke', id, '--agent', 'qa', '--source', 'test']
  fails(root, /no longer says/, ...choice('db', 'three', '--status', 'approved', '--supersedes', id))
  assert.match(ok(root, ...args).warning, /remain unverified/)
  assert.deepEqual(ok(root, 'resume').conflict_in, ['changed_records'])
  fails(root, /changed after/, 'export', path.join(temporary(t), 'out'), '--plain')
})

test('a copy warning does not disclose the original project path', t => {
  const root = started(t)
  approved(root, 'db', 'one')
  const copy = path.join(temporary(t), 'copy')
  fs.cpSync(root, copy, { recursive: true })
  const { warning } = ok(copy, 'resume')
  assert.match(warning, /copy of/)
  assert.equal(warning.includes(root), false)
})

test('a record arriving during trust stays outside the reviewed inventory', t => {
  const root = started(t)
  approved(root, 'db', 'one')
  const source = started(t)
  const id = approved(source, 'cache', 'arrived later')
  const sourceFile = local(source, 'decisions', id + '.json')
  const target = local(root, 'decisions', id + '.json')
  const hook = path.join(temporary(t), 'arrival.mjs')
  fs.writeFileSync(hook, `import fs from 'node:fs'
const rename = fs.renameSync
fs.renameSync = (from, to) => {
  if (to.endsWith('.origin')) fs.copyFileSync(${JSON.stringify(sourceFile)}, ${JSON.stringify(target)})
  return rename(from, to)
}`)
  const preview = ok(root, 'trust', '--preview')
  const result = run(root, ['trust', '--confirm', preview.revision], undefined, { NODE_OPTIONS: '--import ' + pathToFileURL(hook).href })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(result.stdout).status, 'conflict')
  assert.match(ok(root, 'resume').warning, new RegExp(id))
  fails(root, /not recorded or imported/, 'export', path.join(temporary(t), 'out'), '--plain')
})
