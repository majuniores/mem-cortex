// Registers the server of a project in the applications installed on this
// computer, and checks that it starts the way they start it. Everything else in
// their settings stays as it was, and a copy of the previous file stays beside it.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { claudeAdd, quote, serverOf } from './bootstrap.mjs'
import { discover, init, projectId } from './project.mjs'
import { check, writeAtomic } from './store.mjs'
import { dropTable, readTable, setTable } from './toml.mjs'

// Codex and ChatGPT Desktop read the same file on one computer.
const targets = [
  { client: 'claude-code', names: ['claude-code'] },
  { client: 'claude-desktop', names: ['claude-desktop'] },
  { client: 'codex, chatgpt-desktop', names: ['codex', 'chatgpt-desktop'] },
  { client: 'antigravity', names: ['antigravity'] }
]
export const CONNECTS = targets.flatMap(target => target.names)

const machine = () => ({ platform: process.platform, home: os.homedir(), env: process.env })
const real = file => { try { return fs.realpathSync(file) } catch { return file } }

// Applications often install a command outside the PATH of this shell.
function onPath(name, { platform, home, env }) {
  const dirs = [...(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean), path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local')]
  const files = dirs.flatMap(dir => (platform === 'win32' ? ['.exe', '.cmd'] : ['']).map(end => path.join(dir, name + end)))
  return files.find(file => {
    try { return fs.statSync(file).isFile() && (fs.accessSync(file, fs.constants.X_OK), true) } catch { return false }
  })
}
// Where a client keeps its settings, and whether the client seems to be installed.
export function places(client, pc = machine()) {
  const { platform, home, env } = pc
  if (client === 'codex') {
    const dir = env.CODEX_HOME || path.join(home, '.codex')
    return { found: fs.existsSync(dir), files: [path.join(dir, 'config.toml')] }
  }
  if (client === 'antigravity') {
    const gemini = path.join(home, '.gemini')
    const dirs = ['config', 'antigravity', 'antigravity-cli', 'antigravity-ide'].map(name => path.join(gemini, name))
    // The application, the IDE and the command share the first file. Older
    // versions only read one of their own, which newer ones turn into a link.
    const files = dirs.map(dir => path.join(dir, 'mcp_config.json')).filter((file, i) => !i || fs.existsSync(file))
    return { found: dirs.some(dir => fs.existsSync(dir)) || Boolean(onPath('agy', pc)),
      files: files.filter((file, i) => files.findIndex(other => real(other) === real(file)) === i) }
  }
  const base = { win32: env.APPDATA || path.join(home, 'AppData', 'Roaming'), darwin: path.join(home, 'Library', 'Application Support') }[platform] ??
    (env.XDG_CONFIG_HOME || path.join(home, '.config'))
  const usual = path.join(base, 'Claude')
  const present = platform === 'win32' ? packaged(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), usual) : [usual].filter(dir => fs.existsSync(dir))
  return { found: present.length > 0, files: (present.length ? present : [usual]).map(dir => path.join(dir, 'claude_desktop_config.json')) }
}
const list = dir => { try { return fs.readdirSync(dir) } catch { return [] } }
// Windows gives the packaged Claude Desktop a copy of the usual folder. Newer
// versions move out of it, into Claude-Data, and leave a marker that names the new
// one. Its Edit Config button may open yet another copy.
function packaged(local, usual) {
  const isClaude = name => /^(?:.+\.)?claude_/i.test(name)
  const copies = list(path.join(local, 'Packages')).filter(isClaude).map(name => path.join(local, 'Packages', name, 'LocalCache', 'Roaming', 'Claude'))
  const old = [usual, ...copies].filter(dir => fs.existsSync(dir))
  const left = '.user-data-left.'
  const movedTo = dir => list(dir).includes('.user-data-back') ? undefined
    : list(dir).filter(name => name.startsWith(left)).map(name => name.slice(left.length)).find(isClaude)
  // The marker and the folder may differ in capitals, which Windows ignores.
  const data = path.join(local, 'Claude-Data')
  const names = [...list(data).filter(isClaude), ...old.map(movedTo).filter(Boolean)]
  const once = names.filter((name, i) => names.findIndex(other => other.toLowerCase() === name.toLowerCase()) === i)
  return [...once.map(name => path.join(data, name)), ...old.filter(dir => !movedTo(dir))]
}

const isTable = value => value !== null && typeof value === 'object' && !Array.isArray(value)
function parse(text) {
  if (!text.trim()) return {} // Antigravity creates the file empty.
  let data
  // The reason given by the parser quotes the file, which may hold passwords.
  try { data = JSON.parse(text) } catch { throw new Error('The file is not valid JSON') }
  check(isTable(data) && (data.mcpServers === undefined || isTable(data.mcpServers)), 'The file does not have the expected format')
  return data
}
function print(data, text) {
  const indent = /^[\t ]+(?=")/m.exec(text)?.[0] ?? '  '
  const result = JSON.stringify(data, null, indent) + (/\S$/.test(text) ? '' : '\n')
  return text.includes('\r\n') ? result.replaceAll('\n', '\r\n') : result
}
const json = {
  get: (text, name) => parse(text).mcpServers?.[name] ?? null,
  set(text, name, server) {
    const data = parse(text)
    data.mcpServers = { ...data.mcpServers, [name]: { ...data.mcpServers?.[name], ...server, ...(data.mcpServers?.[name]?.disabled ? { disabled: false } : {}) } }
    return print(data, text)
  },
  drop(text, name) {
    const data = parse(text)
    delete data.mcpServers[name]
    return print(data, text)
  }
}
const toml = {
  get: (text, name) => readTable(text, ['mcp_servers', name]),
  set: (text, name, server) => setTable(text, ['mcp_servers', name], { ...server, enabled: undefined }),
  drop: (text, name) => dropTable(text, ['mcp_servers', name])
}
function readSettings(file) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  check(!/[\0\uFFFD]/.test(text), 'The file is not UTF-8 text')
  return text.replace(/^\uFEFF/, '')
}
function writeSettings(file, before, after) {
  const target = real(file) // A link to a file kept elsewhere stays a link.
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
  const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o600
  if (before.trim()) writeAtomic(target + '.mem-cortex-backup', before)
  check(readSettings(file) === before, 'The application changed the file at the same time. Close it and try again')
  writeAtomic(target, after)
  fs.chmodSync(target, mode)
}
// Variables that the user added to the entry stay.
function merged(server, entry) {
  const { MEM_CORTEX_HOME: _, ...others } = isTable(entry?.env) ? entry.env : {}
  const env = { ...Object.fromEntries(Object.entries(others).filter(([, value]) => typeof value === 'string')), ...server.env }
  return { ...server, env: Object.keys(env).length ? env : undefined }
}
function stateOf(entry, { command, args, env }) {
  if (!entry) return { status: 'not_connected' }
  const write = Array.isArray(entry.args) && entry.args.at(-1) === '--write'
  const wanted = [command, [...args.filter(arg => arg !== '--write'), ...(write ? ['--write'] : [])], env?.MEM_CORTEX_HOME]
  if (!isDeepStrictEqual([entry.command, entry.args, entry.env?.MEM_CORTEX_HOME], wanted)) return { status: 'outdated' }
  if (entry.disabled === true || entry.enabled === false) return { status: 'disabled' }
  return { status: 'connected', access: access(write) }
}
const access = write => write ? 'read and write' : 'read only'

// Claude Code rewrites its file all the time, so its own command makes the change.
const claudeFile = () => path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json')
function claudeEntry(name) {
  let projects
  try { projects = JSON.parse(readSettings(claudeFile()) || '{}').projects } catch { throw new Error('The file is not valid JSON') }
  // The name already identifies the folder, which may be written in other ways.
  return Object.values(projects ?? {}).map(project => project?.mcpServers?.[name]).find(Boolean) ?? null
}
function claude(command, root, args) {
  // Windows only starts a .cmd file through its shell.
  const shell = command.endsWith('.cmd')
  const options = { cwd: root, encoding: 'utf8', timeout: 60000, windowsHide: true, shell }
  const done = shell ? spawnSync([command, ...args].map(quote).join(' '), options) : spawnSync(command, args, options)
  check(done.status === 0, 'The claude command failed: ' + (done.error?.message ?? (done.stderr.trim() || done.stdout.trim())))
}

// Starts the server like a desktop application does, without the variables and
// the PATH of this shell, and asks it which memory it serves.
const inherited = ['HOME', 'LOGNAME', 'USER', 'SHELL', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERNAME', 'USERPROFILE']
function verify({ command, args, env }, root) {
  const messages = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mem-cortex-connect', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/call', params: { name: 'cortex_resume', arguments: { budget: '500' } } }
  ]
  const { stdout, stderr, error } = spawnSync(command, args, { cwd: os.homedir(), encoding: 'utf8', timeout: 20000, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => inherited.includes(key.toUpperCase()))), ...env },
    input: messages.map(m => JSON.stringify({ jsonrpc: '2.0', ...m })).join('\n') + '\n' })
  let answer
  try { answer = JSON.parse(stdout.trim().split(/\r?\n/)[1]).result } catch {}
  const reason = error?.message ?? (answer ? answer.isError && answer.content[0].text : stderr.trim() || 'no answer')
  check(!reason, 'The server did not start, so nothing was changed: ' + reason)
  const { project } = JSON.parse(answer.content[0].text)
  check(project.path === root && project.id === projectId(root), 'The server answered for another project: ' + project.path)
}

function chosen(client) {
  check(client === undefined || CONNECTS.includes(client), 'Use --client with one of: ' + CONNECTS.join(', ') + '. For other applications use bootstrap')
  return client === undefined ? targets : targets.filter(target => target.names.includes(client))
}
// Runs one step for each settings file, so a problem in one leaves the others.
function each(client, step) {
  const pc = machine()
  return chosen(client).flatMap(({ client: label, names }) => {
    const row = (config, work) => {
      try { return { client: label, ...work(), config } } catch (error) {
        return { client: label, status: 'failed', problem: `${error.message}. To do it by hand, see: mem-cortex bootstrap --client ${names[0]}`, config }
      }
    }
    if (names[0] === 'claude-code') {
      const command = onPath('claude', pc)
      // Its settings may exist without the command, such as when only the desktop application is used.
      const problem = 'The claude command was not found. Install Claude Code, open a new terminal and try again.'
      if (!command) return [{ client: label, status: client ? 'failed' : 'not_installed', ...(client || fs.existsSync(claudeFile()) ? { problem } : {}) }]
      return [row(claudeFile(), () => step({ claude: command }))]
    }
    const { found, files } = places(names[0], pc)
    if (!found && !client) return [{ client: label, status: 'not_installed' }]
    return files.map(file => row(file, () => step({ file, format: names[0] === 'codex' ? toml : json })))
  })
}
export function connect(cli, { write = false, check: only = false, client } = {}) {
  check(!only || !write, 'Use --check without --write')
  chosen(client)
  const known = discover()
  check(known || !only, 'No mem-cortex project. Run connect at the intended root.')
  const { root, notice } = known && known !== fs.realpathSync(process.cwd()) ? { root: known } : only ? { root: known } : init({ agents: true })
  const { name, server } = serverOf(cli, root, write)
  verify(server, root)
  const clients = each(client, ({ claude: command, file, format }) => {
    const look = () => stateOf(command ? claudeEntry(name) : format.get(readSettings(file), name), server)
    const before = look()
    if (only) return before
    if (before.status === 'connected' && before.access === access(write)) return { ...before, changed: false }
    if (command) {
      if (before.status !== 'not_connected') claude(command, root, ['mcp', 'remove', name, '--scope', 'local'])
      claude(command, root, claudeAdd(name, server))
    } else {
      const text = readSettings(file)
      writeSettings(file, text, format.set(text, name, merged(server, format.get(text, name))))
    }
    check(look().status === 'connected', 'The application did not keep the server')
    return { ...look(), changed: true }
  })
  const installed = clients.filter(row => row.status !== 'not_installed')
  const ok = installed.length > 0 && installed.every(row => row.status === 'connected')
  const next = !installed.length ? ['None of these applications was found. Install one, or name it with --client.']
    : only ? ok ? [] : ['Run mem-cortex connect to fix the ones that are not connected. Add --write to let them save work.']
    : ['Quit the connected applications completely and open them again.',
      'Ask each one to call cortex_resume and compare project.path with the root above.',
      ...(write ? [] : ['These connections are read only. To let the applications save work, run: mem-cortex connect --write']),
      'If one does not list the server, quit it first, run connect again and then open it.']
  return { ok, root, project: projectId(root), server: name, ...(only ? {} : { access: access(write) }), verified: true, clients, ...(notice ? { notice } : {}), ...(next.length ? { next } : {}) }
}
export function disconnect(cli, { client } = {}) {
  const root = discover()
  check(root, 'No mem-cortex project. Run disconnect in the folder of the project.')
  const { name } = serverOf(cli, root, false)
  const clients = each(client, ({ claude: command, file, format }) => {
    const text = command ? '' : readSettings(file)
    if (!(command ? claudeEntry(name) : format.get(text, name))) return { status: 'disconnected', changed: false }
    if (command) claude(command, root, ['mcp', 'remove', name, '--scope', 'local'])
    else writeSettings(file, text, format.drop(text, name))
    return { status: 'disconnected', changed: true }
  })
  return { ok: clients.every(row => row.status !== 'failed'), root, server: name, clients, next: ['The memory of the project was kept. Restart the applications to stop the server.'] }
}
