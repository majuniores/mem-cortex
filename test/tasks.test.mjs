import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fails, note, ok, started, temporary, tools } from './helpers.mjs'

const add = (root, title, ...more) => ok(root, 'task', 'add', '--agent', 'lead', '--title', title, ...more).task
const act = (root, action, id, agent, ...more) => ok(root, 'task', action, id, '--agent', agent, ...more)

test('a task moves from open to done and leaves the active list', t => {
  const a = started(t)
  const id = add(a, 'Build the form', '--files', 'src/form.js')
  assert.deepEqual(ok(a, 'resume').tasks.map(x => [x.id, x.status]), [[id, 'open']])
  assert.equal(ok(a, 'resume').status, 'ready')
  act(a, 'claim', id, 'claude')
  const [active] = ok(a, 'resume').tasks
  assert.deepEqual([active.status, active.agent, active.files], ['claimed', 'claude', ['src/form.js']])
  act(a, 'done', id, 'claude', '--note', 'Tests pass')
  assert.deepEqual(ok(a, 'resume').tasks, [])
  const [finished] = ok(a, 'tasks', '--all').tasks
  assert.deepEqual([finished.status, finished.note], ['done', 'Tests pass'])
})
test('a claimed task belongs to one agent until released or taken over', t => {
  const a = started(t)
  const id = add(a, 'Build the form')
  act(a, 'claim', id, 'Claude')
  act(a, 'claim', id, 'claude')
  fails(a, /claimed by claude/i, 'task', 'claim', id, '--agent', 'cursor')
  fails(a, /claimed by claude/i, 'task', 'done', id, '--agent', 'cursor')
  act(a, 'claim', id, 'cursor', '--take-over')
  fails(a, /claimed by cursor/i, 'task', 'release', id, '--agent', 'claude')
  act(a, 'release', id, 'cursor')
  act(a, 'claim', id, 'claude')
})
test('finishing needs a claim, and finished tasks stay finished', t => {
  const a = started(t)
  const id = add(a, 'Build the form')
  fails(a, /claim/i, 'task', 'done', id, '--agent', 'claude')
  act(a, 'claim', id, 'claude')
  act(a, 'done', id, 'claude')
  fails(a, /already done/i, 'task', 'claim', id, '--agent', 'claude')
})
test('delegated tasks are reserved for the named agent', t => {
  const a = started(t)
  const id = add(a, 'Review', '--assignee', 'cursor')
  fails(a, /assigned to cursor/i, 'task', 'claim', id, '--agent', 'claude')
  act(a, 'claim', id, 'Cursor')
})
test('a task waits for the tasks it depends on', t => {
  const a = started(t)
  const first = add(a, 'Create the schema')
  const second = add(a, 'Build the API', '--depends', first)
  assert.deepEqual(ok(a, 'resume').tasks.find(x => x.id === second).blocked_by, [first])
  fails(a, /waiting for/i, 'task', 'claim', second, '--agent', 'claude')
  act(a, 'claim', first, 'claude')
  act(a, 'done', first, 'claude')
  act(a, 'claim', second, 'claude')
  fails(a, /unknown task/i, 'task', 'add', '--agent', 'x', '--title', 'y', '--depends', randomUUID())
})
test('a cancelled dependency keeps blocking until the user decides', t => {
  const a = started(t)
  const first = add(a, 'Create the schema')
  const second = add(a, 'Build the API', '--depends', first)
  act(a, 'cancel', first, 'lead')
  fails(a, /waiting for/i, 'task', 'claim', second, '--agent', 'claude')
})
test('claiming files another agent is changing gives a warning', t => {
  const a = started(t)
  const one = add(a, 'Form', '--files', 'src/form/')
  const two = add(a, 'Styles', '--files', './src/form/style.css, docs/a.md')
  const three = add(a, 'Docs', '--files', 'src/formatter.js')
  act(a, 'claim', one, 'claude')
  const result = act(a, 'claim', two, 'cursor')
  assert.deepEqual(result.overlaps, [{ task: one, agent: 'claude', files: ['src/form/style.css'] }])
  assert.match(result.warning, /files/)
  assert.equal(act(a, 'claim', three, 'codex').overlaps, undefined)
})
test('tasks appear in search and activity', t => {
  const a = started(t)
  add(a, 'Configurar produção')
  const found = ok(a, 'search', 'producao')
  assert.deepEqual([found.total, found.tasks_total, found.tasks[0].status], [1, 1, 'open'])
  assert.deepEqual(ok(a, 'activity').entries.map(e => e.type), ['task'])
})
test('a task changed on two devices is a conflict that release settles', t => {
  const a = started(t), b = temporary(t), out = path.join(temporary(t), 'x.json'), back = out + '2'
  fs.copyFileSync(path.join(a, 'CORTEX.md'), path.join(b, 'CORTEX.md'))
  const id = add(a, 'Build the form')
  ok(a, 'export', out, '--plain')
  ok(b, 'import', out)
  act(a, 'claim', id, 'claude')
  act(b, 'claim', id, 'cursor')
  ok(b, 'export', back, '--plain')
  assert.equal(ok(a, 'import', back).status, 'conflict')
  assert.deepEqual(ok(a, 'resume').conflict_in, ['tasks'])
  fails(a, /conflict/i, 'task', 'done', id, '--agent', 'claude')
  act(a, 'release', id, 'lead')
  assert.equal(ok(a, 'resume').status, 'ready')
})
test('task records that break the rules fail closed', t => {
  const a = started(t)
  const id = add(a, 'Build the form')
  const dir = path.join(a, '.mem-cortex', 'tasks')
  const record = JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8'))
  const other = { ...record, id: randomUUID() }
  fs.writeFileSync(path.join(dir, other.id + '.json'), JSON.stringify(other))
  fails(a, /task/i, 'resume')
})
test('MCP clients can share tasks but not take over a claim', t => {
  const a = started(t)
  const [created] = tools(a, [['cortex_task_add', { title: 'Build the form', agent: 'lead' }]], { write: true })
  const [claimed, refused, list] = tools(a, [['cortex_task_update', { task: created.task, action: 'claim', agent: 'one' }],
    ['cortex_task_update', { task: created.task, action: 'claim', agent: 'two' }], ['cortex_tasks']], { write: true })
  assert.equal(claimed.status, 'claimed')
  assert.match(refused.error, /claimed by one/)
  assert.equal(list.tasks[0].agent, 'one')
  assert.match(tools(a, [['cortex_task_update', { task: created.task, action: 'take-over', agent: 'two' }]], { write: true })[0].error, /action/)
  assert.match(tools(a, [['cortex_task_add', { title: 'x', agent: 'y' }]])[0].error, /unknown tool/i)
})
test('MCP records fall back to the name the client announced', t => {
  const a = started(t)
  tools(a, [['cortex_handoff', { base: 'empty', goal: 'g', done: 'd', next: 'n' }]], { write: true })
  assert.equal(ok(a, 'resume').tips[0].agent, 'test-client')
  tools(a, [['cortex_handoff', { base: ok(a, 'resume').base, agent: 'reviewer', goal: 'g', done: 'd', next: 'n' }]], { write: true })
  assert.equal(ok(a, 'resume').tips[0].agent, 'reviewer')
})
test('tasks do not change the base of work in progress', t => {
  const a = started(t)
  const { base } = ok(a, 'resume')
  add(a, 'Something new')
  ok(a, ...note(base))
})
