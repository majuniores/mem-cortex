import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { approved, choice, cli, fails, note, ok, run, started, temporary, tools } from './helpers.mjs'

// Scopes live in one home, so tests in this file use their own organization
// names and a private home whenever they touch the global scope.
const at = (root, own) => (...args) => {
  const res = run(root, args, undefined, { MEM_CORTEX_HOME: own })
  assert.equal(res.status, 0, res.stderr)
  return JSON.parse(res.stdout)
}
const fact = (topic, text) => ['decide', '--agent', 'owner', '--topic', topic, '--decision', text, '--source', 'owner', '--status', 'approved']

test('nothing from outside the project appears until it is linked', t => {
  const a = started(t), own = temporary(t)
  const go = at(a, own)
  go('init', '--scope', 'global')
  go(...fact('language', 'Reply in Portuguese'), '--scope', 'global')
  assert.deepEqual(go('resume').inherited, [])
  assert.equal(go('search', 'portuguese').total, 0)
  go('link', 'global')
  const [scope] = go('resume').inherited
  assert.equal(scope.scope, 'global')
  assert.equal(scope.in_force[0].decision, 'Reply in Portuguese')
  assert.deepEqual(go('search', 'portuguese').decisions.map(d => d.scope), ['global'])
  go('unlink', 'global')
  assert.deepEqual(go('resume').inherited, [])
})
test('the closest scope wins on the same topic', t => {
  const a = started(t), own = temporary(t)
  const go = at(a, own)
  for (const [scope, text] of [['global', 'Tabs'], ['org:acme', 'Two spaces']]) {
    go('init', '--scope', scope)
    go(...fact('Indentation', text), '--scope', scope)
  }
  go(...fact('language', 'Portuguese'), '--scope', 'global')
  go('link', 'global')
  go('link', 'org:acme')
  let [org, global] = go('resume').inherited
  assert.deepEqual([org.scope, org.in_force[0].decision], ['org:acme', 'Two spaces'])
  assert.deepEqual(global.in_force.map(r => r.decision), ['Portuguese'])
  assert.deepEqual(global.overridden, ['Indentation'])
  go(...fact('indentation', 'Four spaces'))
  ;[org] = go('resume').inherited
  assert.deepEqual(org.in_force, [])
})
test('a link can be limited to some topics', t => {
  const a = started(t), own = temporary(t)
  const go = at(a, own)
  go('init', '--scope', 'global')
  go(...fact('language', 'Portuguese'), '--scope', 'global')
  go(...fact('health', 'Private note'), '--scope', 'global')
  go('link', 'global', '--topics', 'Language, style')
  assert.ok(!JSON.stringify(go('resume')).includes('Private note'))
  assert.equal(go('resume').inherited[0].in_force.length, 1)
  assert.equal(go('search', 'private').total, 0)
})
test('a project belongs to at most one organization', t => {
  const a = started(t), own = temporary(t)
  const go = at(a, own)
  for (const name of ['org:acme', 'org:globex']) go('init', '--scope', name)
  go('link', 'org:acme')
  const res = run(a, ['link', 'org:globex'], undefined, { MEM_CORTEX_HOME: own })
  assert.equal(res.status, 1)
  assert.match(res.stderr, /org:acme/)
})
test('a changed organization decision makes an earlier base stale', t => {
  const a = started(t), own = temporary(t)
  const go = at(a, own)
  go('init', '--scope', 'org:acme')
  go('link', 'org:acme')
  const { base } = go('resume')
  go(...fact('deploy', 'Fridays are frozen'), '--scope', 'org:acme')
  const res = run(a, note(base), undefined, { MEM_CORTEX_HOME: own })
  assert.match(res.stderr, /decisions in force changed/i)
  go(...note(go('resume').base))
})
test('scope names cannot escape the home and must exist before linking', t => {
  const a = started(t)
  for (const name of ['org:../x', 'org:', 'org:A B', 'team:x', '/tmp']) fails(a, /scope/i, 'init', '--scope', name)
  fails(a, /init --scope org:nowhere/, 'link', 'org:nowhere')
})
test('a linked scope that is absent on this device is reported, not fatal', t => {
  const a = started(t), own = temporary(t)
  const go = at(a, own)
  go('init', '--scope', 'org:acme')
  go('link', 'org:acme')
  fs.rmSync(path.join(own, 'orgs', 'acme'), { recursive: true })
  const [scope] = go('resume').inherited
  assert.deepEqual([scope.scope, scope.missing], ['org:acme', true])
})
test('an unreadable linked scope stops the project instead of being skipped', t => {
  const a = started(t), own = temporary(t)
  const go = at(a, own)
  const { root } = go('init', '--scope', 'org:acme')
  go('link', 'org:acme')
  fs.writeFileSync(path.join(root, 'CORTEX.md'), 'something else')
  assert.match(run(a, ['resume'], undefined, { MEM_CORTEX_HOME: own }).stderr, /org:acme.*Unsupported/)
})
test('MCP clients cannot change links', t => {
  const a = started(t)
  const [res] = tools(a, [['cortex_link', { scope: 'global' }]], { write: true })
  assert.match(res.error, /unknown tool/i)
})

test('every new project has its own identity, kept by init and refresh', t => {
  const a = started(t), b = started(t)
  const id = ok(a, 'discover').project
  assert.match(id, /^[0-9a-f-]{36}$/)
  assert.notEqual(id, ok(b, 'discover').project)
  assert.equal(ok(a, 'init').project, id)
  const file = path.join(a, 'CORTEX.md')
  fs.appendFileSync(file, '\nHand-written addition\n')
  ok(a, 'init', '--refresh')
  assert.equal(ok(a, 'discover').project, id)
  assert.ok(!fs.readFileSync(file, 'utf8').includes('Hand-written'))
  assert.match(fs.readFileSync(path.join(a, '.mem-cortex', 'CORTEX.previous.md'), 'utf8'), /Hand-written/)
})
test('a marker written by an earlier version still works and can gain an identity', t => {
  const a = temporary(t)
  fs.writeFileSync(path.join(a, 'CORTEX.md'), '<!-- mem-cortex/v1 -->\n# mem-cortex\n')
  assert.equal(ok(a, 'discover').project, null)
  ok(a, 'resume')
  ok(a, 'init', '--refresh')
  assert.match(ok(a, 'discover').project, /^[0-9a-f-]{36}$/)
})

const secret = { MEM_CORTEX_PASSPHRASE: 'a long test passphrase' }
function withKey(root, args, env = secret) {
  const res = run(root, args, undefined, env)
  assert.equal(res.status, 0, res.stderr)
  return JSON.parse(res.stdout)
}
function twin(t, a) {
  const b = temporary(t)
  fs.copyFileSync(path.join(a, 'CORTEX.md'), path.join(b, 'CORTEX.md'))
  return b
}
// Folders on two devices may have different names.
const state = root => ({ ...ok(root, 'resume'), project: ok(root, 'discover').project })
test('an encrypted export restores the full history on another device', t => {
  const a = started(t), b = twin(t, a), out = path.join(temporary(t), 'memory.cortex')
  const old = approved(a, 'database', 'Use Supabase')
  approved(a, 'database', 'Use MySQL', '--supersedes', old)
  ok(a, ...note(ok(a, 'resume').base, 'one'))
  ok(a, ...note(ok(a, 'resume').base, 'two'))
  withKey(a, ['export', out])
  assert.ok(!fs.readFileSync(out, 'utf8').includes('MySQL'))
  assert.deepEqual(withKey(b, ['import', out]).added, { handoffs: 2, decisions: 2, tasks: 0 })
  assert.deepEqual(state(b), state(a))
  assert.deepEqual(withKey(b, ['import', out]).added, { handoffs: 0, decisions: 0, tasks: 0 })
  assert.match(run(b, ['import', out], undefined, { MEM_CORTEX_PASSPHRASE: 'the wrong passphrase' }).stderr, /passphrase/)
})
test('exporting without encryption must be explicit and never overwrites', t => {
  const a = started(t), out = path.join(temporary(t), 'memory.json')
  fails(a, /--plain/, 'export', out)
  assert.equal(fs.existsSync(out), false)
  ok(a, 'export', out, '--plain')
  fails(a, /exists/i, 'export', out, '--plain')
  assert.match(run(a, ['export', out + '2'], undefined, { MEM_CORTEX_PASSPHRASE: 'short' }).stderr, /12/)
})
test('importing another project is refused, and a fresh folder adopts the identity', t => {
  const a = started(t), b = started(t), fresh = started(t), out = path.join(temporary(t), 'memory.json')
  ok(a, ...note('empty'))
  ok(a, 'export', out, '--plain')
  ok(b, ...note('empty'))
  fails(b, /different project/, 'import', out)
  assert.equal(ok(b, 'resume').tips.length, 1)
  ok(fresh, 'import', out)
  assert.equal(ok(fresh, 'discover').project, ok(a, 'discover').project)
})
test('a damaged or altered bundle changes nothing', t => {
  const a = started(t), b = twin(t, a), dir = temporary(t), out = path.join(dir, 'memory.json')
  const { saved } = ok(a, ...note('empty'))
  ok(a, ...note(saved))
  ok(a, 'export', out, '--plain')
  const bundle = JSON.parse(fs.readFileSync(out, 'utf8'))
  const variant = (name, change) => {
    const copy = structuredClone(bundle)
    change(copy)
    const file = path.join(dir, name)
    fs.writeFileSync(file, JSON.stringify(copy))
    return file
  }
  ok(b, 'init')
  fails(b, /missing/i, 'import', variant('gap.json', x => { x.records.handoffs = x.records.handoffs.filter(r => r.id !== saved) }))
  fails(b, /invalid/i, 'import', variant('id.json', x => { x.records.handoffs[0].id = '../../escape' }))
  assert.equal(ok(b, 'resume').status, 'empty')
  ok(b, 'import', out)
  fails(b, /differs/i, 'import', variant('edit.json', x => { x.records.handoffs[0].goal = 'Something else' }))
})
test('two devices converge through a shared folder', t => {
  const a = started(t), b = twin(t, a), shared = temporary(t)
  ok(b, 'init')
  approved(a, 'database', 'Use MySQL')
  withKey(a, ['sync', shared])
  // The first time, the user says that both are one project.
  assert.match(run(b, ['sync', shared], undefined, secret).stderr, /no record in common/)
  withKey(b, ['import', path.join(shared, fs.readdirSync(shared)[0])])
  withKey(b, ['sync', shared])
  ok(b, ...note(ok(b, 'resume').base, 'laptop'))
  withKey(b, ['sync', shared])
  withKey(a, ['sync', shared])
  assert.deepEqual(state(a), state(b))
  assert.equal(ok(a, 'resume').tips[0].agent, 'laptop')
  assert.equal(fs.readdirSync(shared).length, 1)
  assert.match(run(a, ['sync', a], undefined, secret).stderr, /outside the project/)
})

test('doctor reports a healthy project and explains each problem it finds', t => {
  const a = started(t)
  assert.deepEqual(ok(a, 'doctor'), { ok: true, problems: [] })
  spawnSync('git', ['init', '-q'], { cwd: a })
  const { saved } = ok(a, ...note('empty'))
  spawnSync('git', ['add', '-f', '.mem-cortex/' + saved + '.json'], { cwd: a })
  approved(a, 'database', 'Use MySQL for all persistent data')
  approved(a, 'databases', 'Use MySQL for all the persistent data')
  fs.writeFileSync(path.join(a, '.mem-cortex', randomUUID() + '.json.x.tmp'), '')
  const res = run(a, ['doctor'])
  assert.equal(res.status, 1)
  const found = JSON.parse(res.stdout).problems.map(p => p.check)
  for (const name of ['tracked_by_git', 'similar_topics', 'similar_decisions', 'leftover_files']) assert.ok(found.includes(name), name + ' in ' + found)
})
test('doctor still answers when the history is unreadable', t => {
  const a = started(t)
  fs.writeFileSync(path.join(a, '.mem-cortex', randomUUID() + '.json'), '{')
  const res = run(a, ['doctor'])
  assert.equal(res.status, 1)
  assert.equal(JSON.parse(res.stdout).problems[0].check, 'unreadable')
})
test('bootstrap prepares a folder once and prints settings that work', t => {
  const a = temporary(t)
  const first = ok(a, 'bootstrap')
  assert.equal(first.status, 'empty')
  const { command, args } = Object.values(JSON.parse(JSON.stringify(first.settings)).mcpServers)[0]
  assert.deepEqual(args, [cli, 'mcp', a])
  const reply = spawnSync(command, args, { input: '{"jsonrpc":"2.0","id":1,"method":"ping"}\n', encoding: 'utf8' })
  assert.deepEqual(JSON.parse(reply.stdout), { jsonrpc: '2.0', id: 1, result: {} })
  assert.equal(ok(a, 'bootstrap').project, first.project)
})
