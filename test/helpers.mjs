import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

export const cli = fileURLToPath(new URL('../cortex.mjs', import.meta.url))
// Undoes things last to first, because Windows cannot delete a folder that a
// running process still uses.
const undo = new WeakMap()
export function cleanup(t, work) {
  if (!undo.has(t)) {
    undo.set(t, [])
    t.after(async () => { for (const step of undo.get(t).reverse()) await step() })
  }
  undo.get(t).push(work)
}
// Starts a panel and returns its address once it is ready.
export async function startPanel(t, root) {
  const child = spawn(process.execPath, [cli, 'panel', '--port', '0'], { cwd: root, env: { ...process.env, MEM_CORTEX_HOME: home } })
  const gone = new Promise(done => child.on('exit', done))
  cleanup(t, () => { child.kill(); return gone })
  return new URL(JSON.parse(await new Promise((done, fail) => {
    let text = ''
    child.stdout.on('data', part => { text += part; if (text.includes('}')) done(text) })
    gone.then(() => fail(new Error('panel stopped')))
  })).url)
}
export function temporary(t, prefix = 'mc-test-') {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  cleanup(t, () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  return root
}
// Every test process gets its own home, so no test can touch a real one.
export const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mc-home-')))
process.on('exit', () => fs.rmSync(home, { recursive: true, force: true }))
export function run(cwd, args, input, env = {}) {
  const res = spawnSync(process.execPath, [cli, ...args], { cwd, input, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, MEM_CORTEX_HOME: home, MEM_CORTEX_PASSPHRASE: '', ...env } })
  assert.ifError(res.error)
  return res
}
export function ok(root, ...args) {
  const res = run(root, args)
  assert.equal(res.status, 0, res.stderr)
  return JSON.parse(res.stdout)
}
export function fails(root, reason, ...args) {
  const res = run(root, args)
  assert.equal(res.status, 1, res.stdout)
  assert.match(res.stderr, reason)
}
export function started(t) {
  const root = temporary(t)
  ok(root, 'init')
  return root
}
export const note = (base, agent = 'writer') => ['handoff', '--agent', agent, '--base', base,
  '--goal', 'Ship a demo', '--done', 'Created fixture', '--next', 'Verify output', '--evidence', 'sample.txt']
export const choice = (topic, decision, ...more) => ['decide', '--agent', 'writer', '--topic', topic,
  '--decision', decision, '--source', 'planning session', ...more]
export const approved = (root, topic, decision, ...more) => ok(root, ...choice(topic, decision, '--status', 'approved', ...more)).saved
// Calls MCP tools as an older client and returns each parsed result.
export function tools(root, calls, { write = false } = {}) {
  const lines = [{ id: 0, method: 'initialize', params: { clientInfo: { name: 'test-client', version: '1' } } },
    ...calls.map(([name, args = {}], i) => ({ id: i + 1, method: 'tools/call', params: { name, arguments: args } }))]
  const res = run(root, ['mcp', root, ...(write ? ['--write'] : [])], lines.map(l => JSON.stringify({ jsonrpc: '2.0', ...l })).join('\n') + '\n')
  assert.equal(res.status, 0, res.stderr)
  return res.stdout.trim().split(/\r?\n/).slice(1).map(line => {
    const { result, error } = JSON.parse(line)
    if (error || result.isError) return { error: error?.message ?? result.content[0].text }
    return JSON.parse(result.content[0].text)
  })
}
