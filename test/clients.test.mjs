import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { home, ok, run, temporary } from './helpers.mjs'

test('one local setup gives each client its own format and the same server', t => {
  const root = temporary(t, 'São Paulo ')
  const settings = client => {
    const result = run(root, ['bootstrap', '--client', client, '--write'])
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  const all = settings('all')
  const json = settings('claude-desktop')
  assert.equal(settings('antigravity'), json)
  const [[name, server]] = Object.entries(JSON.parse(json).mcpServers)
  assert.deepEqual(server.args.slice(1), ['mcp', root, '--write'])
  assert.equal(server.env.MEM_CORTEX_HOME, home)
  const toml = settings('codex')
  assert.equal(settings('chatgpt-desktop'), toml)
  assert.ok(toml.startsWith('[mcp_servers.' + name + ']'))
  const command = settings('claude-code')
  assert.ok(command.startsWith('claude mcp add ' + name + ' '))
  for (const section of [json, toml, command]) assert.ok(all.includes(section))
})

test('separate desktop servers share work and reject stale handoffs', t => {
  const root = temporary(t)
  function call(client, write, name, args = {}) {
    const settings = ok(root, 'bootstrap', '--client', client, ...(write ? ['--write'] : []))
    const [server] = Object.values(settings.mcpServers)
    const messages = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: client, version: '1' } } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/call', params: { name, arguments: args } }
    ]
    const input = messages.map(m => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n'
    const proc = spawnSync(server.command, server.args, { env: { ...process.env, ...server.env }, input, encoding: 'utf8', timeout: 20000 })
    assert.equal(proc.status, 0, proc.stderr)
    const [init, reply] = proc.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
    assert.match(init.result.instructions, write ? /cortex_handoff/ : /read only/)
    if (!write) assert.doesNotMatch(init.result.instructions, /cortex_handoff/)
    if (reply.error) return reply.error.message
    const text = reply.result.content[0].text
    return reply.result.isError ? text : JSON.parse(text)
  }
  const initial = call('antigravity', false, 'cortex_resume')
  const data = { base: initial.base, goal: 'Guide', done: 'Outline', next: 'Review' }
  const saved = call('claude-desktop', true, 'cortex_handoff', data)
  const next = call('antigravity', false, 'cortex_resume')
  assert.equal(next.project.path, root)
  assert.equal(next.project.id, initial.project.id)
  assert.equal(next.base, saved.base)
  assert.equal(next.tips[0].agent, 'claude-desktop')
  assert.match(call('antigravity', false, 'cortex_handoff', data), /Unknown tool/)
  assert.match(call('antigravity', true, 'cortex_handoff', data), /stale/)
  call('antigravity', true, 'cortex_handoff', { ...data, base: next.base, done: 'Reviewed', next: 'Publish' })
  const [tip] = call('claude-desktop', false, 'cortex_resume').tips
  assert.equal(tip.agent, 'antigravity')
  assert.deepEqual(tip.parents, [saved.saved])
})
