import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const cli = fileURLToPath(new URL('./cortex.mjs', import.meta.url))
function project(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-test-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
function run(cwd, args, input) {
  const res = spawnSync(process.execPath, [cli, ...args], { cwd, input, encoding: 'utf8', timeout: 10000 })
  assert.ifError(res.error)
  return res
}
function ok(root, ...args) {
  const res = run(root, args)
  assert.equal(res.status, 0, res.stderr)
  return JSON.parse(res.stdout)
}
const note = (base, agent = 'writer') => ['handoff', '--agent', agent, '--base', base,
  '--goal', 'Ship a demo', '--done', 'Created fixture', '--next', 'Verify output', '--evidence', 'sample.txt']

test('discovery, nested repository boundary, separate projects', t => {
  const a = project(t), b = project(t)
  assert.equal(ok(a, 'discover').found, false)
  ok(a, 'init')
  ok(a, ...note('empty'))
  ok(b, 'init')
  assert.equal(ok(b, 'resume').status, 'empty')
  const child = path.join(a, 'child')
  fs.mkdirSync(child)
  assert.equal(ok(child, 'discover').root, a)
  fs.mkdirSync(path.join(child, '.git'))
  assert.equal(ok(child, 'discover').found, false)
})
test('agent integration is opt-in, additive and idempotent', t => {
  const a = project(t)
  fs.writeFileSync(path.join(a, 'AGENTS.md'), 'existing')
  ok(a, 'init')
  assert.equal(fs.existsSync(path.join(a, 'CLAUDE.md')), false)
  ok(a, 'init', '--agents')
  ok(a, 'init', '--agents')
  const body = fs.readFileSync(path.join(a, 'AGENTS.md'), 'utf8')
  assert.ok(body.startsWith('existing'))
  assert.equal(body.split('mem-cortex/v1').length, 2)
})
test('ten handoffs retain accurate source, reject stale writes and mark old hits', t => {
  const a = project(t)
  ok(a, 'init')
  let base = 'empty'
  for (let i = 0; i < 10; i++) {
    const agent = 'worker-' + i
    const { saved } = ok(a, ...note(base, agent))
    const state = ok(a, 'resume')
    assert.equal(state.tips[0].agent, agent)
    assert.equal(state.tips[0].evidence, 'sample.txt')
    assert.equal(state.base, saved)
    base = saved
  }
  assert.match(run(a, note('empty')).stderr, /stale/)
  assert.equal(ok(a, 'search', 'WORKER-0').hits[0].current, false)
  assert.equal(ok(a, 'search', 'worker-9').hits[0].current, true)
})
test('parallel histories are visible until an explicit merge', t => {
  const a = project(t)
  ok(a, 'init')
  ok(a, ...note('empty'))
  const other = { ...ok(a, 'resume').tips[0], id: randomUUID(), agent: 'parallel' }
  fs.writeFileSync(path.join(a, '.mem-cortex', other.id + '.json'), JSON.stringify(other))
  const state = ok(a, 'resume')
  assert.equal(state.status, 'conflict')
  assert.equal(run(a, note(other.id)).status, 1)
  ok(a, ...note(state.base, 'reviewer'))
  assert.equal(ok(a, 'resume').tips[0].parents.length, 2)
})
test('incompatible marker and malformed history fail closed', t => {
  const a = project(t)
  const marker = path.join(a, 'CORTEX.md')
  fs.writeFileSync(marker, 'unrelated')
  assert.equal(run(a, ['init']).status, 1)
  assert.equal(fs.readFileSync(marker, 'utf8'), 'unrelated')
  fs.unlinkSync(marker)
  ok(a, 'init')
  fs.writeFileSync(path.join(a, '.mem-cortex', 'bad.json'), '{}')
  assert.equal(run(a, note('empty')).status, 1)
})
test('ignore rules keep notes out of ordinary git add', t => {
  const a = project(t)
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: a }).status, 0)
  ok(a, 'init')
  const { saved } = ok(a, ...note('empty'))
  assert.equal(spawnSync('git', ['check-ignore', '.mem-cortex/' + saved + '.json'], { cwd: a }).status, 0)
})
test('refuses a linked memory directory', t => {
  const a = project(t), b = project(t)
  fs.symlinkSync(b, path.join(a, '.mem-cortex'), 'junction')
  assert.equal(run(a, ['init']).status, 1)
  assert.deepEqual(fs.readdirSync(b), [])
})
function mcp(a, write, calls) {
  const requests = [['initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }],
    ['notifications/initialized'], ['tools/list'], ...calls.map(([name, args]) => ['tools/call', { name, arguments: args }])]
  const lines = requests.map(([method, params], i) => JSON.stringify({ jsonrpc: '2.0', method, params, id: i === 1 ? undefined : i }))
  const res = run(a, ['mcp', a, ...(write ? ['--write'] : [])], lines.join('\n') + '\n')
  assert.equal(res.status, 0, res.stderr)
  return res.stdout.trim().split(/\r?\n/).map(s => JSON.parse(s))
}
test('MCP defaults to read-only and refuses undeclared tools', t => {
  const a = project(t)
  ok(a, 'init')
  const [, list, call] = mcp(a, false, [['cortex_handoff', {}]])
  assert.equal(list.result.tools.length, 2)
  assert.equal(call.error.code, -32602)
})
test('MCP can append with opt-in, search and pass control to CLI', t => {
  const a = project(t)
  ok(a, 'init')
  const data = { base: 'empty', agent: 'model', goal: 'plan', done: 'outlined', next: 'edit' }
  const [, , write, search, resume] = mcp(a, true, [['cortex_handoff', data], ['cortex_search', { query: 'plan' }], ['cortex_resume', {}]])
  assert.equal(JSON.parse(search.result.content[0].text).total, 1)
  assert.equal(JSON.parse(write.result.content[0].text).saved, JSON.parse(resume.result.content[0].text).base)
  assert.equal(ok(a, 'resume').tips[0].agent, 'model')
})
test('search ignores accents and word order but requires every term', t => {
  const a = project(t)
  ok(a, 'init')
  ok(a, 'handoff', '--base', 'empty', '--agent', 'redator', '--goal', 'Publicar guia',
    '--done', 'Esboço do formulário de busca', '--next', 'Revisar')
  assert.equal(ok(a, 'search', 'esboco').total, 1)
  assert.equal(ok(a, 'search', 'BUSCA', 'formulario', 'guia').total, 1)
  assert.equal(ok(a, 'search', 'esboco', 'inexistente').total, 0)
})
