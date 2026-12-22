import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const cli = fileURLToPath(new URL('./cortex.mjs', import.meta.url))
const pkg = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8'))
const revision = '2026-07-28'
// Tool results carry structured content; list and discover results do not.
const payload = reply => reply.result.structuredContent ?? reply.result
const envelope = { 'io.modelcontextprotocol/protocolVersion': revision,
  'io.modelcontextprotocol/clientInfo': { name: 'test-client', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': {} }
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
test('the private ignore rule keeps handoffs and decisions out of git add', t => {
  const a = project(t)
  assert.equal(spawnSync('git', ['init', '-q'], { cwd: a }).status, 0)
  ok(a, 'init')
  ok(a, ...note('empty'))
  const ignore = path.join(a, '.mem-cortex', '.gitignore')
  for (const rule of ['*\n', '*\r\n', '*']) {
    fs.writeFileSync(ignore, rule)
    ok(a, ...choice('database', 'Use MySQL'))
    const add = spawnSync('git', ['add', '--dry-run', '.'], { cwd: a, encoding: 'utf8' })
    assert.equal(add.status, 0, add.stderr)
    assert.match(add.stdout, /CORTEX\.md/)
    assert.doesNotMatch(add.stdout, /\.mem-cortex/)
  }
})
test('an indented wildcard stops initialization and writes without changing local files', t => {
  const a = project(t)
  ok(a, 'init')
  const dir = path.join(a, '.mem-cortex')
  const ignore = path.join(dir, '.gitignore')
  fs.writeFileSync(ignore, ' *\n')
  fails(a, /\.gitignore/, 'init')
  fails(a, /\.gitignore/, ...note('empty'))
  fails(a, /\.gitignore/, ...choice('database', 'Use MySQL'))
  assert.deepEqual(fs.readdirSync(dir), ['.gitignore'])
  assert.equal(fs.readFileSync(ignore, 'utf8'), ' *\n')
})
test('refuses a linked memory directory', t => {
  const a = project(t), b = project(t)
  fs.symlinkSync(b, path.join(a, '.mem-cortex'), 'junction')
  assert.equal(run(a, ['init']).status, 1)
  assert.equal(fs.existsSync(path.join(a, 'CORTEX.md')), false)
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
  assert.ok(list.result.tools.every(tool => tool.annotations.readOnlyHint))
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
const choice = (topic, decision, ...more) => ['decide', '--agent', 'writer', '--topic', topic,
  '--decision', decision, '--source', 'planning session', ...more]
function fails(root, reason, ...args) {
  const res = run(root, args)
  assert.equal(res.status, 1)
  assert.match(res.stderr, reason)
}
test('an approved decision survives later handoffs that omit it', t => {
  const a = project(t)
  ok(a, 'init')
  ok(a, ...choice('database', 'Use MySQL', '--status', 'approved'))
  let base = 'empty'
  base = ok(a, 'resume').base
  for (const agent of ['one', 'two', 'three']) base = ok(a, ...note(base, agent)).base
  const [held] = ok(a, 'resume').decisions.in_force
  assert.equal(held.decision, 'Use MySQL')
  assert.equal(held.source, 'planning session')
})
test('a replaced decision stays in history but is never in force', t => {
  const a = project(t)
  ok(a, 'init')
  const old = ok(a, ...choice('database', 'Use Supabase', '--status', 'approved')).saved
  const now = ok(a, ...choice('database', 'Use MySQL', '--status', 'approved', '--supersedes', old)).saved
  assert.deepEqual(ok(a, 'resume').decisions.in_force.map(r => r.id), [now])
  const states = Object.fromEntries(ok(a, 'decisions').decisions.map(d => [d.record.id, d.state]))
  assert.deepEqual(states, { [old]: 'superseded', [now]: 'in_force' })
  assert.equal(ok(a, 'search', 'supabase').decisions[0].state, 'superseded')
})
test('proposals are the default and do not displace an approved decision', t => {
  const a = project(t)
  ok(a, 'init')
  const approved = ok(a, ...choice('database', 'Use MySQL', '--status', 'approved')).saved
  const proposed = ok(a, ...choice('database', 'Use PostgreSQL')).saved
  const { in_force, proposed: open } = ok(a, 'resume').decisions
  assert.deepEqual(in_force.map(r => r.id), [approved])
  assert.deepEqual(open.map(r => r.id), [proposed])
  fails(a, /proposal/i, ...choice('database', 'Use SQLite', '--supersedes', approved))
})
test('approving over a decision in force requires naming it, even if the topic is spelled differently', t => {
  const a = project(t)
  ok(a, 'init')
  const old = ok(a, ...choice('Hospedagem Padrão', 'Shared', '--status', 'approved')).saved
  fails(a, new RegExp(old), ...choice(' hospedagem padrao ', 'VPS', '--status', 'approved'))
  assert.equal(ok(a, 'decisions').decisions.length, 1)
})
test('revoking retires a decision without a replacement', t => {
  const a = project(t)
  ok(a, 'init')
  const old = ok(a, ...choice('database', 'Use MySQL', '--status', 'approved')).saved
  fails(a, /supersedes/, ...choice('database', 'Drop it', '--status', 'revoked'))
  ok(a, ...choice('database', 'No database needed', '--status', 'revoked', '--supersedes', old))
  assert.deepEqual(ok(a, 'resume').decisions, { in_force: [], proposed: [], conflicts: [] })
  fails(a, /retired|unknown/i, ...choice('database', 'Back', '--status', 'approved', '--supersedes', old))
})
test('decisions require a source and a known status', t => {
  const a = project(t)
  ok(a, 'init')
  fails(a, /source/, 'decide', '--agent', 'writer', '--topic', 'database', '--decision', 'Use MySQL')
  fails(a, /status/, ...choice('database', 'Use MySQL', '--status', 'maybe'))
})
test('contradictory approvals from parallel copies are reported until resolved', t => {
  const a = project(t), b = project(t)
  ok(a, 'init')
  ok(b, 'init')
  const one = ok(a, ...choice('database', 'Use MySQL', '--status', 'approved')).saved
  const two = ok(b, ...choice('Database', 'Use PostgreSQL', '--status', 'approved')).saved
  const file = path.join('.mem-cortex', 'decisions', two + '.json')
  fs.copyFileSync(path.join(b, file), path.join(a, file))
  assert.deepEqual(ok(a, 'resume').decisions.conflicts.map(c => c.sort()), [[one, two].sort()])
  ok(a, ...choice('database', 'Use MySQL', '--status', 'approved', '--supersedes', one + ',' + two))
  assert.deepEqual(ok(a, 'resume').decisions.conflicts, [])
})
test('malformed or linked decision ledgers fail closed', t => {
  const a = project(t), b = project(t), c = project(t)
  ok(a, 'init')
  const { saved } = ok(a, ...choice('database', 'Use MySQL', '--status', 'approved'))
  const file = path.join(a, '.mem-cortex', 'decisions', saved + '.json')
  const record = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...record, supersedes: [randomUUID()] }))
  fails(a, /missing/i, 'resume')
  ok(b, 'init')
  fs.symlinkSync(c, path.join(b, '.mem-cortex', 'decisions'), 'junction')
  fails(b, /unsafe/i, ...choice('database', 'Use MySQL'))
  assert.deepEqual(fs.readdirSync(c), [])
})
test('MCP clients can read decisions but only propose new ones', t => {
  const a = project(t)
  ok(a, 'init')
  const input = { agent: 'model', topic: 'database', decision: 'Use MySQL', source: 'chat' }
  const names = mcp(a, false, [])[1].result.tools.map(tool => tool.name)
  assert.ok(names.includes('cortex_decisions') && !names.includes('cortex_propose'))
  const [, , saved, refused, listed] = mcp(a, true, [['cortex_propose', input],
    ['cortex_propose', { ...input, status: 'approved' }], ['cortex_decisions', {}]])
  assert.ok(JSON.parse(saved.result.content[0].text).saved)
  assert.equal(refused.error.code, -32602)
  assert.deepEqual(JSON.parse(listed.result.content[0].text).decisions.map(d => d.state), ['proposed'])
})
function backdate(root, id, days) {
  const file = path.join(root, '.mem-cortex', id + '.json')
  const time = new Date(Date.now() - days * 86400000).toISOString()
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), time }))
  return time
}
test('activity reports recent work across agents, newest first', t => {
  const a = project(t)
  ok(a, 'init')
  const old = ok(a, ...note('empty', 'claude-desktop')).saved
  const mid = ok(a, ...note(old, 'claude-code')).saved
  const last = ok(a, ...note(mid, 'cursor')).saved
  const oldTime = backdate(a, old, 10)
  backdate(a, mid, 2)
  backdate(a, last, 1)
  const choiceId = ok(a, ...choice('database', 'Use MySQL')).saved
  const ids = (...args) => ok(a, 'activity', ...args).entries.map(e => e.record.id)
  assert.deepEqual(ids(), [choiceId, last, mid])
  assert.deepEqual(ids('--since', '36h'), [choiceId, last])
  assert.deepEqual(ids('--since', oldTime.slice(0, 10)), [choiceId, last, mid, old])
  assert.deepEqual(ids('--since', '30d', '--agent', 'Claude'), [mid, old])
  const report = ok(a, 'activity')
  assert.deepEqual(report.agents, { writer: 1, cursor: 1, 'claude-code': 1 })
  assert.deepEqual(report.entries.map(e => e.type), ['decision', 'handoff', 'handoff'])
  assert.equal(report.entries[0].state, 'proposed')
})
test('activity rejects unclear periods and unknown options', t => {
  const a = project(t)
  ok(a, 'init')
  for (const since of ['last week', '7', '2026-02-31', '99999999999d']) fails(a, /since/, 'activity', '--since', since)
  fails(a, /unknown/i, 'activity', '--until', '7d')
})
test('MCP clients can read activity without write access', t => {
  const a = project(t)
  ok(a, 'init')
  ok(a, ...note('empty', 'cursor'))
  const [, , res] = mcp(a, false, [['cortex_activity', { since: '1d' }]])
  assert.deepEqual(JSON.parse(res.result.content[0].text).agents, { cursor: 1 })
})
// Sends raw JSON-RPC lines, so a test can choose the era or break a rule.
function wire(a, lines, { write = false } = {}) {
  const res = run(a, ['mcp', a, ...(write ? ['--write'] : [])], lines.map(l => JSON.stringify(l)).join('\n') + '\n')
  assert.equal(res.status, 0, res.stderr)
  return { replies: res.stdout.trim().split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s)), stderr: res.stderr }
}
const modern = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params: { ...params, _meta: envelope } })
const tool = (id, name, args) => modern(id, 'tools/call', { name, arguments: args })

test('a modern client is served without an initialize handshake', t => {
  const a = project(t)
  ok(a, 'init')
  const { replies } = wire(a, [modern(1, 'tools/list'), tool(2, 'cortex_handoff', { base: 'empty', agent: 'model',
    goal: 'plan', done: 'outlined', next: 'edit' }), tool(3, 'cortex_resume', {}), tool(4, 'cortex_decisions', {})], { write: true })
  assert.deepEqual(replies.map(r => r.id), [1, 2, 3, 4])
  const [list, saved, resumed, decisions] = replies.map(r => payload(r))
  assert.equal(list.resultType, 'complete')
  assert.equal(list.ttlMs, 0)
  assert.equal(list.cacheScope, 'private')
  assert.equal(list._meta['io.modelcontextprotocol/serverInfo'].version, pkg.version)
  assert.ok(list.tools.some(t => t.name === 'cortex_resume'))
  assert.equal(replies[1].result.content[0].type, 'text')
  assert.equal(saved.saved, resumed.base)
  assert.equal(resumed.tips[0].agent, 'model')
  assert.deepEqual(decisions.in_force, [])
})

test('server/discover advertises the revision, identity and cache hints', t => {
  const a = project(t)
  ok(a, 'init')
  const result = payload(wire(a, [modern(1, 'server/discover')]).replies[0])
  assert.deepEqual(result.supportedVersions, [revision])
  assert.deepEqual(result.capabilities, { tools: {} })
  assert.deepEqual(result._meta['io.modelcontextprotocol/serverInfo'], { name: 'mem-cortex', version: pkg.version })
  assert.equal(result.resultType, 'complete')
  assert.equal(result.ttlMs, 0)
  assert.equal(result.cacheScope, 'private')
})

test('an older client still gets the initialize handshake and the same tools', t => {
  const a = project(t)
  ok(a, 'init')
  const [, list] = mcp(a, false, [])
  const { replies } = wire(a, [modern(1, 'server/discover')])
  assert.equal(replies[0].result.resultType, 'complete')
  assert.deepEqual(list.result.tools, wire(a, [modern(2, 'tools/list')]).replies[0].result.tools)
})

test('modern requests must declare a supported revision and their capabilities', t => {
  const a = project(t)
  ok(a, 'init')
  const missing = { ...envelope }
  delete missing['io.modelcontextprotocol/clientCapabilities']
  const wrong = { ...envelope, 'io.modelcontextprotocol/protocolVersion': '2025-06-18' }
  const { replies } = wire(a, [
    { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: missing } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: wrong } },
    { jsonrpc: '2.0', id: 3, method: 'ping', params: { _meta: envelope } },
    modern(4, 'tools/call', { name: 'cortex_missing', arguments: {} }),
    { jsonrpc: '2.0', id: 5, method: 'tools/list' },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'cortex_resume', arguments: { extra: 'x' } } }
  ])
  const byId = Object.fromEntries(replies.map(r => [r.id, r]))
  // An incomplete envelope is malformed before its revision is read.
  assert.equal(byId[1].error.code, -32602)
  assert.deepEqual(byId[2].error, { code: -32022, message: 'Unsupported protocol version',
    data: { supported: [revision], requested: '2025-06-18' } })
  // ping is not part of this revision; older clients keep it.
  assert.equal(byId[3].error?.code, -32601)
  assert.equal(byId[4].error.code, -32602)
  // Without the envelope a request is an older one and needs the handshake.
  assert.equal(byId[5].error.code, -32002)
  assert.equal(byId[6].error.code, -32002)
  assert.equal(byId[5].result, undefined)
})

test('the CLI and the server report the same version', t => {
  const a = project(t)
  ok(a, 'init')
  const { replies } = wire(a, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }])
  assert.equal(replies[0].result.serverInfo.version, pkg.version)
  assert.match(run(a, ['--help']).stdout, /mem-cortex init/)
})

test('a handoff from an older client that creates a conflict asks for a decision', t => {
  const a = project(t)
  ok(a, 'init')
  const saved = JSON.parse(mcp(a, true, [['cortex_handoff', { base: 'empty', agent: 'one', goal: 'g', done: 'd', next: 'n' }]])[2].result.content[0].text)
  const parallel = { ...ok(a, 'resume').tips[0], id: randomUUID(), agent: 'parallel' }
  fs.writeFileSync(path.join(a, '.mem-cortex', parallel.id + '.json'), JSON.stringify(parallel))
  // A stale base is refused until the reader reconciles the two tips.
  const stale = wire(a, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    tool(2, 'cortex_handoff', { base: saved.saved, agent: 'three', goal: 'g', done: 'd', next: 'n' })], { write: true }).replies
  assert.equal(stale[1].result.isError, true)
  assert.match(stale[1].result.content[0].text, /stale/)
  const reconciled = ok(a, 'resume').base
  const { replies } = wire(a, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    tool(2, 'cortex_handoff', { base: reconciled, agent: 'three', goal: 'g', done: 'd', next: 'n' })], { write: true })
  assert.equal(replies[0].result.protocolVersion, '2025-06-18')
  assert.equal(payload(replies[1]).status, 'ready')
  const resumed = payload(wire(a, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    tool(2, 'cortex_resume', {})]).replies[1])
  assert.equal(resumed.tips.length, 1)
})

test('an older client gets execution errors without fields from the newer revision', t => {
  const a = project(t)
  ok(a, 'init')
  const [, , res] = mcp(a, false, [['cortex_search', { query: ' ' }]])
  assert.deepEqual(Object.keys(res.result).sort(), ['content', 'isError'])
})
test('MCP decisions refuse a project whose history is invalid', t => {
  const a = project(t)
  ok(a, 'init')
  fs.writeFileSync(path.join(a, '.mem-cortex', 'bad.json'), '{}')
  const [, , res] = mcp(a, false, [['cortex_decisions', {}]])
  assert.equal(res.result.isError, true)
})
test('contradictory decisions change the main status and warn on handoff', t => {
  const a = project(t)
  ok(a, 'init')
  const id = ok(a, ...choice('database', 'Use MySQL', '--status', 'approved')).saved
  copyDecision(a, id, { decision: 'Use SQLite' })
  const state = ok(a, 'resume')
  assert.equal(state.status, 'conflict')
  assert.deepEqual(state.conflict_in, ['decisions'])
  // The work is still recorded. Refusing it would lose the handoff.
  const [, , res] = mcp(a, true, [['cortex_handoff', { base: state.base, agent: 'one', goal: 'g', done: 'd', next: 'n' }]])
  const saved = JSON.parse(res.result.content[0].text)
  assert.equal(saved.status, 'conflict')
  assert.match(saved.warning, /decisions/)
})
function copyDecision(root, id, changes) {
  const dir = path.join(root, '.mem-cortex', 'decisions')
  const record = { ...JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8')), id: randomUUID(), ...changes }
  fs.writeFileSync(path.join(dir, record.id + '.json'), JSON.stringify(record))
  return record.id
}
test('a handoff is refused when a decision in force changed after the agent read it', t => {
  const a = project(t)
  ok(a, 'init')
  const old = ok(a, ...choice('database', 'Use SQLite', '--status', 'approved')).saved
  const { base } = ok(a, 'resume')
  ok(a, ...choice('database', 'Use MySQL', '--status', 'approved', '--supersedes', old))
  fails(a, /decisions in force changed/i, ...note(base))
  ok(a, ...note(ok(a, 'resume').base))
})
test('a new proposal does not invalidate work in progress', t => {
  const a = project(t)
  ok(a, 'init')
  ok(a, ...choice('database', 'Use SQLite', '--status', 'approved'))
  const { base } = ok(a, 'resume')
  ok(a, ...choice('database', 'Use MySQL'))
  ok(a, ...note(base))
})
test('a decision can only replace or revoke one on the same topic', t => {
  const a = project(t)
  ok(a, 'init')
  const old = ok(a, ...choice('database', 'Use MySQL', '--status', 'approved')).saved
  for (const status of ['approved', 'revoked']) {
    fails(a, /same topic/, ...choice('language', 'Portuguese', '--status', status, '--supersedes', old))
  }
  assert.equal(ok(a, 'resume').decisions.in_force[0].id, old)
})
test('search totals include decisions', t => {
  const a = project(t)
  ok(a, 'init')
  ok(a, ...choice('database', 'Use MySQL', '--status', 'approved'))
  const { total, handoffs_total, decisions_total } = ok(a, 'search', 'mysql')
  assert.deepEqual({ total, handoffs_total, decisions_total }, { total: 1, handoffs_total: 0, decisions_total: 1 })
})
test('a project with decisions but no handoffs is not reported as empty', t => {
  const a = project(t)
  ok(a, 'init')
  assert.equal(ok(a, 'resume').status, 'empty')
  ok(a, ...choice('database', 'Use MySQL', '--status', 'approved'))
  assert.equal(ok(a, 'resume').status, 'ready')
})
test('a refused initialize does not open the session', t => {
  const a = project(t)
  ok(a, 'init')
  const bad = { ...envelope, 'io.modelcontextprotocol/protocolVersion': '1900-01-01' }
  const { replies } = wire(a, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { _meta: bad } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' }])
  assert.equal(replies[0].error.code, -32022)
  assert.equal(replies[1].error.code, -32002)
})
test('simultaneous writers on one machine leave a single history', async t => {
  const a = project(t)
  ok(a, 'init')
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => new Promise(done => {
    execFile(process.execPath, [cli, ...note('empty', 'w' + i)], { cwd: a }, error => done(!error))
  })))
  assert.equal(results.filter(Boolean).length, 1)
  assert.equal(ok(a, 'resume').status, 'ready')
})
test('a lock left by a crashed writer does not block the project forever', t => {
  const a = project(t)
  ok(a, 'init')
  const lock = path.join(a, '.mem-cortex', '.lock')
  fs.writeFileSync(lock, 'crashed')
  const past = new Date(Date.now() - 3600000)
  fs.utimesSync(lock, past, past)
  ok(a, ...note('empty'))
  assert.equal(fs.existsSync(lock), false)
})
test('a very long history still loads', t => {
  const a = project(t)
  ok(a, 'init')
  let parents = []
  for (let i = 0; i < 12000; i++) {
    const id = randomUUID()
    fs.writeFileSync(path.join(a, '.mem-cortex', id + '.json'), JSON.stringify({ version: 1, id, parents,
      time: new Date(1.7e12 + i).toISOString(), agent: 'a', goal: 'g', done: 'd', next: 'n' }))
    parents = [id]
  }
  assert.equal(ok(a, 'resume').base, parents[0])
})
test('obvious credentials are refused without echoing them', t => {
  const a = project(t)
  ok(a, 'init')
  const secret = 'ghp_' + 'a1B2'.repeat(9)
  const res = run(a, ['handoff', '--base', 'empty', '--agent', 'x', '--goal', 'g', '--done', 'token ' + secret, '--next', 'n'])
  assert.equal(res.status, 1)
  assert.match(res.stderr, /credential/i)
  assert.ok(!res.stderr.includes(secret))
  assert.equal(ok(a, 'resume').status, 'empty')
})
