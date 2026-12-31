import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { stableNode } from '../lib/bootstrap.mjs'
import { places } from '../lib/connect.mjs'
import { dropTable, readTable, setTable } from '../lib/toml.mjs'
import { run, temporary } from './helpers.mjs'

const windows = process.platform === 'win32'
// Stands in for the claude command. It keeps servers the way Claude Code does.
const fakeClaude = `
import fs from 'node:fs'
import path from 'node:path'
const [mcp, action, ...rest] = process.argv.slice(2)
const file = path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json')
const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { projects: {} }
const servers = ((data.projects[process.cwd().replaceAll('\\\\', '/')] ??= {}).mcpServers ??= {})
const env = {}
const words = []
const own = rest.includes('--') ? rest.splice(rest.indexOf('--')).slice(1) : []
while (rest.length) {
  const part = rest.shift()
  if (part === '-e') { const [key, ...value] = rest.shift().split('='); env[key] = value.join('=') }
  else if (part === '--scope') rest.shift()
  else words.push(part)
}
if (process.env.FAKE_CLAUDE_FAILS) { console.error('settings are locked'); process.exit(1) }
if (action === 'add') {
  if (servers[words[0]]) { console.error('already exists'); process.exit(1) }
  servers[words[0]] = { type: 'stdio', command: own[0], args: own.slice(1), env }
} else delete servers[words[0]]
fs.writeFileSync(file, JSON.stringify(data))
`
// A computer with its own home, where only the named applications exist.
function computer(t, ...installed) {
  const home = temporary(t, 'mc user ')
  const bin = path.join(home, 'bin')
  fs.mkdirSync(bin)
  const env = { HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local'),
    XDG_CONFIG_HOME: '', CODEX_HOME: '', CLAUDE_CONFIG_DIR: path.join(home, 'claude'), PATH: bin, Path: bin }
  if (windows) env.PATH = env.Path = bin + ';' + path.join(process.env.SystemRoot, 'System32')
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR)
  const desktop = path.join(...({ win32: [env.APPDATA], darwin: [home, 'Library', 'Application Support'] }[process.platform] ?? [home, '.config']), 'Claude', 'claude_desktop_config.json')
  const files = { desktop, codex: path.join(home, '.codex', 'config.toml'), antigravity: path.join(home, '.gemini', 'config', 'mcp_config.json'),
    claude: path.join(env.CLAUDE_CONFIG_DIR, '.claude.json') }
  for (const name of installed) {
    if (name !== 'claude') { fs.mkdirSync(path.dirname(files[name]), { recursive: true }); continue }
    fs.writeFileSync(path.join(bin, 'claude.mjs'), fakeClaude)
    if (windows) fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "%~dp0claude.mjs" %*\r\n`)
    else fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(bin, 'claude.mjs')}' "$@"\n`, { mode: 0o755 })
  }
  const root = temporary(t, 'São Paulo ')
  const call = (args, more = {}) => {
    const { status, stdout, stderr } = run(root, args, undefined, { ...env, ...more })
    return { code: status, stderr, ...(stdout ? JSON.parse(stdout) : {}) }
  }
  return { home, root, env, files, call, json: name => JSON.parse(fs.readFileSync(files[name], 'utf8')) }
}
const statuses = result => Object.fromEntries(result.clients.map(row => [row.client, row.status]))

test('connect registers one working server in every installed application', t => {
  const pc = computer(t, 'claude', 'desktop', 'codex', 'antigravity')
  fs.writeFileSync(pc.files.desktop, JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } }, null, 4))
  fs.writeFileSync(pc.files.codex, 'model = "m" # mine\n\n[mcp_servers.other]\ncommand = "x"\n')
  fs.writeFileSync(pc.files.antigravity, '') // Its first start leaves the file empty.
  const done = pc.call(['connect', '--write'])
  assert.equal(done.code, 0, done.stderr)
  assert.deepEqual(statuses(done), { 'claude-code': 'connected', 'claude-desktop': 'connected', 'codex, chatgpt-desktop': 'connected', antigravity: 'connected' })
  assert.equal(done.verified, true)
  assert.equal(done.access, 'read and write')
  const desktop = pc.json('desktop')
  assert.equal(desktop.theme, 'dark')
  assert.deepEqual(desktop.mcpServers.other, { command: 'x' })
  assert.match(fs.readFileSync(pc.files.desktop, 'utf8'), /\n {4}"theme"/)
  const wanted = desktop.mcpServers[done.server]
  assert.deepEqual(wanted.args.slice(1), ['mcp', pc.root, '--write'])
  assert.deepEqual(pc.json('antigravity').mcpServers, { [done.server]: wanted })
  const toml = fs.readFileSync(pc.files.codex, 'utf8')
  assert.ok(toml.startsWith('model = "m" # mine\n\n[mcp_servers.other]\ncommand = "x"\n'))
  assert.deepEqual(readTable(toml, ['mcp_servers', done.server]), wanted)
  const [kept] = Object.values(pc.json('claude').projects)
  assert.deepEqual(kept.mcpServers[done.server], { type: 'stdio', ...wanted })
  // The previous settings stay beside the new ones.
  assert.deepEqual(JSON.parse(fs.readFileSync(pc.files.desktop + '.mem-cortex-backup', 'utf8')).mcpServers, { other: { command: 'x' } })
  assert.ok(fs.existsSync(path.join(pc.root, 'CORTEX.md')))
})

test('the registered servers pass work between clients of both protocol revisions', t => {
  const pc = computer(t, 'claude', 'desktop', 'codex', 'antigravity')
  const { server } = pc.call(['connect', '--write'])
  const entries = { codex: readTable(fs.readFileSync(pc.files.codex, 'utf8'), ['mcp_servers', server]), antigravity: pc.json('antigravity').mcpServers[server],
    desktop: pc.json('desktop').mcpServers[server], claude: Object.values(pc.json('claude').projects)[0].mcpServers[server] }
  const speak = ({ command, args, env }, messages) => {
    const input = messages.map(m => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n'
    const { stdout, stderr } = spawnSync(command, args, { cwd: pc.home, env: { ...process.env, ...env }, input, encoding: 'utf8', timeout: 20000 })
    assert.ok(stdout, stderr)
    return JSON.parse(JSON.parse(stdout.trim().split(/\r?\n/).at(-1)).result.content[0].text)
  }
  const older = client => (name, args = {}) => speak(entries[client], [
    { id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: client, version: '1' } } },
    { method: 'notifications/initialized' }, { id: 1, method: 'tools/call', params: { name, arguments: args } }])
  // What agy 1.6.6 sends.
  const _meta = { 'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {}, url: {} }, roots: { listChanged: true } },
    'io.modelcontextprotocol/clientInfo': { name: 'antigravity-client', version: 'v1.0.0' }, 'io.modelcontextprotocol/protocolVersion': '2026-07-28' }
  const antigravity = (name, args = {}) => speak(entries.antigravity, [{ id: 1, method: 'server/discover', params: { _meta } },
    { method: 'notifications/roots/list_changed', params: {} }, { id: 2, method: 'tools/list', params: { _meta } }, { id: 3, method: 'tools/call', params: { _meta, name, arguments: args } }])
  let last
  for (const [agent, call] of [['codex', older('codex')], ['antigravity-client', antigravity], ['desktop', older('desktop')], ['claude', older('claude')], ['codex', older('codex')]]) {
    const { base, tips, project } = call('cortex_resume')
    assert.equal(project.path, pc.root)
    assert.equal(tips[0]?.agent, last)
    call('cortex_handoff', { base, goal: 'Guide', done: 'Part by ' + agent, next: 'Continue' })
    last = agent
  }
})

test('connect again changes nothing, and check reports without writing', t => {
  const pc = computer(t, 'claude', 'desktop', 'codex', 'antigravity')
  const before = pc.call(['connect', '--check'])
  assert.equal(before.code, 1)
  assert.match(before.stderr, /No mem-cortex project/)
  pc.call(['connect', '--write'])
  const contents = () => Object.values(pc.files).map(file => fs.readFileSync(file, 'utf8'))
  const first = contents()
  const again = pc.call(['connect', '--write'])
  assert.deepEqual(again.clients.map(row => row.changed), [false, false, false, false])
  const checked = pc.call(['connect', '--check'])
  assert.equal(checked.code, 0, checked.stderr)
  assert.equal(checked.verified, true)
  assert.deepEqual(checked.clients.map(row => row.access), Array(4).fill('read and write'))
  assert.deepEqual(contents(), first)
  // Leaving out --write makes the connections read only.
  const less = pc.call(['connect'])
  assert.equal(less.access, 'read only')
  assert.deepEqual(pc.call(['connect', '--check']).clients.map(row => row.access), Array(4).fill('read only'))
  assert.ok(!JSON.stringify(pc.json('claude')).includes('--write'))
})

test('check notices a missing, changed or disabled server', t => {
  const pc = computer(t, 'desktop', 'codex', 'antigravity')
  const { server } = pc.call(['connect'])
  const desktop = pc.json('desktop')
  desktop.mcpServers[server].command = '/gone/node'
  fs.writeFileSync(pc.files.desktop, JSON.stringify(desktop))
  fs.writeFileSync(pc.files.codex, '')
  const anti = pc.json('antigravity')
  anti.mcpServers[server].disabled = true
  fs.writeFileSync(pc.files.antigravity, JSON.stringify(anti))
  const checked = pc.call(['connect', '--check'])
  assert.equal(checked.code, 1)
  assert.deepEqual(statuses(checked), { 'claude-code': 'not_installed', 'claude-desktop': 'outdated', 'codex, chatgpt-desktop': 'not_connected', antigravity: 'disabled' })
  const fixed = pc.call(['connect'])
  assert.equal(fixed.code, 0, fixed.stderr)
  assert.equal(pc.call(['connect', '--check']).code, 0)
})

test('settings that cannot be read are left alone and the others still connect', t => {
  const pc = computer(t, 'claude', 'desktop', 'codex', 'antigravity')
  const broken = { desktop: '{ "mcpServers": { }, // note\n}', codex: 'mcp_servers = { a = { command = "x" } }\n', antigravity: '{ "mcpServers": [] }' }
  for (const [name, text] of Object.entries(broken)) fs.writeFileSync(pc.files[name], text)
  const result = pc.call(['connect'])
  assert.equal(result.code, 1)
  assert.deepEqual(statuses(result), { 'claude-code': 'connected', 'claude-desktop': 'failed', 'codex, chatgpt-desktop': 'failed', antigravity: 'failed' })
  for (const row of result.clients.slice(1)) assert.match(row.problem, /mem-cortex bootstrap --client/)
  for (const [name, text] of Object.entries(broken)) {
    assert.equal(fs.readFileSync(pc.files[name], 'utf8'), text)
    assert.ok(!fs.existsSync(pc.files[name] + '.mem-cortex-backup'))
  }
  const locked = pc.call(['connect', '--write', '--client', 'claude-code'], { FAKE_CLAUDE_FAILS: '1' })
  assert.equal(locked.code, 1)
  assert.match(locked.clients[0].problem, /settings are locked/)
})

test('only applications that exist are touched, unless one is named', t => {
  const pc = computer(t)
  const none = pc.call(['connect'])
  assert.equal(none.code, 1)
  assert.deepEqual(new Set(Object.values(statuses(none))), new Set(['not_installed']))
  assert.ok(!fs.existsSync(path.join(pc.home, '.codex')) && !fs.existsSync(path.join(pc.home, '.gemini')))
  const named = pc.call(['connect', '--client', 'chatgpt-desktop'])
  assert.equal(named.code, 0, named.stderr)
  assert.deepEqual(statuses(named), { 'codex, chatgpt-desktop': 'connected' })
  assert.match(pc.call(['connect', '--client', 'claude-code']).clients[0].problem, /claude command/)
  assert.equal(none.clients[0].problem, undefined)
  fs.writeFileSync(pc.files.claude, '{}')
  assert.match(pc.call(['connect']).clients[0].problem, /claude command/)
  assert.match(pc.call(['connect', '--client', 'cursor']).stderr, /Use --client with one of/)
})

test('disconnect removes only the server of this project', t => {
  const pc = computer(t, 'claude', 'desktop', 'codex', 'antigravity')
  fs.writeFileSync(pc.files.codex, '[mcp_servers.other]\ncommand = "x"\n')
  fs.writeFileSync(pc.files.desktop, '{"mcpServers":{"other":{"command":"x"}}}')
  pc.call(['connect'])
  const result = pc.call(['disconnect'])
  assert.equal(result.code, 0, result.stderr)
  assert.deepEqual(new Set(Object.values(statuses(result))), new Set(['disconnected']))
  assert.equal(fs.readFileSync(pc.files.codex, 'utf8').trim(), '[mcp_servers.other]\ncommand = "x"')
  assert.deepEqual(pc.json('desktop').mcpServers, { other: { command: 'x' } })
  assert.deepEqual(pc.json('antigravity').mcpServers, {})
  assert.deepEqual(Object.values(pc.json('claude').projects)[0].mcpServers, {})
  assert.deepEqual(pc.call(['disconnect']).clients.map(row => row.changed), [false, false, false, false])
  assert.ok(fs.existsSync(path.join(pc.root, 'CORTEX.md')))
})

test('a linked settings file stays a link and keeps its permissions', { skip: windows }, t => {
  const pc = computer(t, 'antigravity')
  const real = path.join(pc.home, 'dotfiles.json')
  fs.writeFileSync(real, '{}', { mode: 0o640 })
  fs.symlinkSync(real, pc.files.antigravity)
  const old = path.join(pc.home, '.gemini', 'antigravity')
  fs.mkdirSync(old)
  fs.symlinkSync(real, path.join(old, 'mcp_config.json')) // Newer versions link the old place to the new one.
  const result = pc.call(['connect', '--client', 'antigravity'])
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.clients.length, 1)
  assert.ok(fs.lstatSync(pc.files.antigravity).isSymbolicLink())
  assert.equal(fs.statSync(real).mode & 0o777, 0o640)
  assert.ok(JSON.parse(fs.readFileSync(real, 'utf8')).mcpServers[result.server])
})

test('each system keeps the settings in its own place', t => {
  const home = temporary(t)
  const env = { APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local') }
  const find = (platform, client, more = {}) => places(client, { platform, home, env: { ...env, ...more } })
  const config = 'claude_desktop_config.json'
  assert.deepEqual(find('darwin', 'claude-desktop'), { found: false, files: [path.join(home, 'Library', 'Application Support', 'Claude', config)] })
  assert.deepEqual(find('linux', 'claude-desktop').files, [path.join(home, '.config', 'Claude', config)])
  assert.deepEqual(find('win32', 'claude-desktop').files, [path.join(env.APPDATA, 'Claude', config)])
  // The packaged version for Windows reads a copy of its own.
  const own = path.join(env.LOCALAPPDATA, 'Packages', 'Claude_abc123', 'LocalCache', 'Roaming', 'Claude')
  fs.mkdirSync(own, { recursive: true })
  assert.deepEqual(find('win32', 'claude-desktop'), { found: true, files: [path.join(own, config)] })
  fs.mkdirSync(path.join(env.APPDATA, 'Claude'), { recursive: true })
  assert.deepEqual(find('win32', 'claude-desktop').files, [path.join(env.APPDATA, 'Claude', config), path.join(own, config)])
  // Since 3.1623 it moves to a folder of its own and leaves a marker in the old one.
  const moved = path.join(env.LOCALAPPDATA, 'Claude-Data', 'claude_abc123')
  fs.rmSync(path.join(env.APPDATA, 'Claude'), { recursive: true })
  fs.writeFileSync(path.join(own, '.user-data-left.claude_abc123'), '')
  assert.deepEqual(find('win32', 'claude-desktop'), { found: true, files: [path.join(moved, config)] })
  fs.mkdirSync(moved, { recursive: true })
  assert.deepEqual(find('win32', 'claude-desktop'), { found: true, files: [path.join(moved, config)] })
  // The folder may exist before the move, or the data may have come back.
  fs.writeFileSync(path.join(own, '.user-data-back'), '')
  assert.deepEqual(find('win32', 'claude-desktop').files, [path.join(moved, config), path.join(own, config)])
  // The one from the Microsoft Store has a longer name.
  const store = path.join(env.LOCALAPPDATA, 'Packages', 'AnthropicPBC.Claude_def456', 'LocalCache', 'Roaming', 'Claude')
  fs.mkdirSync(store, { recursive: true })
  assert.ok(find('win32', 'claude-desktop').files.includes(path.join(store, config)))
  assert.deepEqual(find('linux', 'codex', { CODEX_HOME: path.join(home, 'cx') }).files, [path.join(home, 'cx', 'config.toml')])
  // Older versions of Antigravity only read the old place.
  const old = path.join(home, '.gemini', 'antigravity')
  fs.mkdirSync(old, { recursive: true })
  assert.deepEqual(find('linux', 'antigravity'), { found: true, files: [path.join(home, '.gemini', 'config', 'mcp_config.json')] })
  fs.writeFileSync(path.join(old, 'mcp_config.json'), '')
  assert.deepEqual(find('linux', 'antigravity').files, [path.join(home, '.gemini', 'config', 'mcp_config.json'), path.join(old, 'mcp_config.json')])
})

test('Node installed by Homebrew is named by the link that survives an upgrade', { skip: windows }, t => {
  const prefix = temporary(t)
  const real = path.join(prefix, 'Cellar', 'node@22', '22.1.0', 'bin', 'node')
  fs.mkdirSync(path.dirname(real), { recursive: true })
  fs.writeFileSync(real, '')
  assert.equal(stableNode(real), real)
  fs.mkdirSync(path.join(prefix, 'opt'))
  fs.symlinkSync(path.join(prefix, 'Cellar', 'node@22', '22.1.0'), path.join(prefix, 'opt', 'node@22'))
  assert.equal(stableNode(real), path.join(prefix, 'opt', 'node@22', 'bin', 'node'))
  assert.equal(stableNode(process.execPath), process.execPath)
})

const at = ['mcp_servers', 'mine']
const values = { command: "/it's/node", args: ['C:\\a b\\c.mjs', 'mcp', '--write'], env: { MEM_CORTEX_HOME: '/h' } }
test('TOML edits keep everything else as it was', () => {
  const text = `# top
title = """
[mcp_servers.mine]
command = "not this" """
list = [ # numbers
  1, "]", ']',
]
"quoted key" = { a = [1, 2], b = 'x' }
when = 2026-01-01T00:00:00Z

[[profiles]]
name = "a" # keep

[mcp_servers."other.one"]
command = "x"
`
  const added = setTable(text, at, values)
  assert.ok(added.startsWith(text))
  assert.deepEqual(readTable(added, at), values)
  assert.equal(setTable(added, at, values), added)
  assert.equal(dropTable(added, at).trimEnd(), text.trimEnd())
  assert.equal(readTable(text, at), null)
  assert.equal(dropTable(text, at), text)
})

test('TOML edits replace a server that Codex or the user wrote in another form', () => {
  const text = `[mcp_servers.mine] # my note
command = "old\\u0041"
startup_timeout_sec = 30
args = [
  "a", # first
  '''b''',
]
enabled = false

[mcp_servers.mine.env]
MEM_CORTEX_HOME = "/old"
EXTRA = "1"

[mcp_servers.mine.tools.cortex_resume]
approval_mode = "approve"

[mcp_servers.next]
command = "y"
`
  assert.deepEqual(readTable(text, at), { command: 'oldA', startup_timeout_sec: undefined, args: ['a', 'b'], enabled: false,
    env: { MEM_CORTEX_HOME: '/old', EXTRA: '1' }, tools: { cortex_resume: { approval_mode: 'approve' } } })
  const next = setTable(text, at, { ...values, enabled: undefined })
  const result = readTable(next, at)
  assert.deepEqual([result.command, result.args, result.env, result.enabled], [values.command, values.args, values.env, undefined])
  assert.match(next, /startup_timeout_sec = 30/)
  assert.match(next, /# my note/)
  assert.match(next, /\[mcp_servers\.mine\.tools\.cortex_resume\]\napproval_mode = "approve"\n\n\[mcp_servers\.next\]\ncommand = "y"\n$/)
  assert.doesNotMatch(next, /\/old|EXTRA/)
  assert.equal(dropTable(text, at), '[mcp_servers.next]\ncommand = "y"\n')
  const crlf = setTable(text.replaceAll('\n', '\r\n'), at, values)
  assert.equal(crlf.replaceAll('\r\n', '').includes('\n'), false)
  assert.deepEqual(readTable(crlf, at).args, values.args)
})

test('TOML that cannot be edited safely is refused', () => {
  for (const text of ['mcp_servers = { a = { command = "x" } }', '[mcp_servers]\nmine = { command = "x" }', '[mcp_servers]\nmine.command = "x"',
    'mcp_servers.mine.command = "x"', '[[mcp_servers]]\na = 1', 'a = "open', 'a = [1, 2', 'a = """open', '[open\na = 1', 'just words', 'a = 1 b = 2', 'a =', 'a = { b = 1',
    '[mcp_servers.mine]\n[mcp_servers.mine]', '<<<<<<< HEAD']) {
    assert.throws(() => setTable(text, at, values), Error, text)
    assert.throws(() => dropTable(text, at), Error, text)
  }
})
