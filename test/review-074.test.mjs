import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { approved, choice, fails, home, ok, run, started, tools } from './helpers.mjs'

const local = (root, name) => path.join(root, '.mem-cortex', name)
function edit(file, change) {
  const data = JSON.parse(fs.readFileSync(file))
  change(data)
  fs.writeFileSync(file, JSON.stringify(data))
}

test('discover rejects options and organization names stay portable', t => {
  const root = started(t)
  for (const key of ['scope', 'unknown']) fails(root, /Unknown option/, 'discover', '--' + key, 'global')
  for (const org of ['nul', 'con', 'com1', 'lpt9']) fails(root, /Reserved/, 'init', '--scope', 'org:' + org)
  ok(root, 'init', '--scope', 'org:console')
})

test('configuration paths must be unambiguous', t => {
  const root = started(t)
  const config = name => run(root, ['bootstrap', '--client', 'claude-code'], undefined, { MEM_CORTEX_HOME: path.join(home, name) })
  assert.match(config('name\u202e').stderr, /bidirectional/)
  if (process.platform === 'win32') {
    assert.match(config('cost$').stderr, /Windows shells/)
    assert.match(config('two words').stdout, /"MEM_CORTEX_HOME=.*two words"/)
  }
})

test('MCP handles an invalid name and continues the session', t => {
  const [bad, state] = tools(started(t), [[{}], ['cortex_resume']])
  assert.match(bad.error, /Invalid tool name/)
  assert.equal(state.status, 'empty')
})

test('doctor reports oversized ignore files in JSON', t => {
  const root = started(t)
  fs.writeFileSync(local(root, '.gitignore'), ' '.repeat(300000))
  const report = JSON.parse(run(root, ['doctor']).stdout)
  assert.equal(report.ok, false)
  assert.ok(report.problems.some(p => p.check === 'unreadable' && p.message.includes('.gitignore')))
})

test('empty lock directories recover and nonempty ones are preserved', t => {
  const root = started(t)
  const lock = local(root, '.lock')
  fs.mkdirSync(lock)
  approved(root, 'one', 'first')
  fs.mkdirSync(lock + '.takeover')
  fs.writeFileSync(lock, 'abandoned')
  fs.utimesSync(lock, 1, 1)
  approved(root, 'two', 'second')
  fs.mkdirSync(lock)
  fs.writeFileSync(path.join(lock, 'keep'), 'safe')
  fails(root, /private backup/, ...choice('three', 'third'))
  assert.equal(fs.readFileSync(path.join(lock, 'keep'), 'utf8'), 'safe')
})

test('ambiguous assignments stay private and suggest policy wording', t => {
  const root = started(t)
  fails(root, /policy reference/, ...choice('policy', 'password: policy2024'))
  const id = approved(root, 'policy', 'password policy 2024')
  edit(local(root, 'decisions/' + id + '.json'), r => { r.topic = 'password: policy2024' })
  ok(root, 'trust')
  const result = run(root, choice('other', 'new text', '--supersedes', id, '--status', 'approved'))
  assert.equal(result.status, 1)
  assert.match(result.stderr, /same topic/)
  assert.doesNotMatch(result.stderr, /policy2024/)
})

test('migration explains both historical replacements and newly joined topics', t => {
  const root = started(t)
  const old = approved(root, 'деплой', 'first')
  const next = approved(root, 'деплой', 'second', '--supersedes', old)
  approved(root, 'e-mail', 'one')
  const other = approved(root, 'unrelated', 'two')
  edit(local(root, 'decisions/' + next + '.json'), r => { r.topic = 'деплои' })
  edit(local(root, 'decisions/' + other + '.json'), r => { r.topic = 'e–mail' })
  ok(root, 'trust')
  const token = fs.readFileSync(local(root, '.origin'), 'utf8').trim()
  edit(path.join(home, 'trusted', token), entry => { delete entry.legacyTopics })
  const state = ok(root, 'resume')
  assert.match(state.warning, /now crosses topics/)
  assert.match(state.warning, /now conflict/)
  assert.ok(state.warning.includes(old) && state.warning.includes(next))
  assert.ok(state.conflict_in.includes('decisions'))
  ok(root, 'trust')
  assert.equal(ok(root, 'resume').warning, undefined)
  assert.ok(ok(root, 'resume').conflict_in.includes('decisions'))
})
