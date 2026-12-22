// Prepares a folder and prints the settings each client needs. It never edits
// another application's configuration.
import { createHash } from 'node:crypto'
import path from 'node:path'
import { load } from './memory.mjs'
import { init } from './project.mjs'
import { check, fold } from './store.mjs'

const CLIENTS = ['claude-desktop', 'cursor', 'lm-studio', 'codex', 'claude-code']

export function bootstrap(cli, { write = false, client } = {}) {
  check(client === undefined || CLIENTS.includes(client), 'Use --client with one of: ' + CLIENTS.join(', '))
  const { root, project, skipped, notice } = init({ agents: true })
  // Two clients may have folders of the same name, and an entry with the same
  // name would replace the other. Tool names have to stay short for some clients.
  const folder = fold(path.basename(root)).replace(/[^a-z0-9]+/g, '-').slice(0, 15).replace(/^-|-$/g, '') || 'project'
  const name = 'mem-cortex-' + folder + '-' + createHash('sha256').update(root).digest('hex').slice(0, 8)
  // Desktop applications often start without the shell's PATH.
  const command = process.execPath
  const args = [cli, 'mcp', root, ...(write ? ['--write'] : [])]
  // The client starts the server on its own, without this shell's variables.
  const home = process.env.MEM_CORTEX_HOME && path.resolve(process.env.MEM_CORTEX_HOME)
  check(![command, ...args, home].some(value => /\p{Bidi_Control}/u.test(value)),
    'A configuration path contains bidirectional control characters. Rename it before configuring the client.')
  const json = { mcpServers: { [name]: { command, args, ...(home ? { env: { MEM_CORTEX_HOME: home } } : {}) } } }
  if (client && notice) console.error(notice)
  if (client === 'codex') return `[mcp_servers.${name}]\ncommand = ${toml(command)}\nargs = [${args.map(toml).join(', ')}]\n` + (home ? `env = { MEM_CORTEX_HOME = ${toml(home)} }\n` : '')
  if (client === 'claude-code') return ['claude', 'mcp', 'add', name, ...(home ? ['-e', 'MEM_CORTEX_HOME=' + home] : []), '--', command, ...args].map(quote).join(' ') + '\n'
  if (client) return JSON.stringify(json, null, 2) + '\n'
  return { root, project, status: load(root).state.status, write, ...(skipped ? { skipped } : {}), ...(notice ? { notice } : {}),
    settings: json,
    next: ['Paste settings into Claude Desktop, Cursor or LM Studio. For other clients, run: mem-cortex bootstrap --client codex, or --client claude-code' + (write ? ', with --write' : ''),
      'Restart the client, then ask: is there a Cortex here? Read it before starting.'] }
}
// A TOML literal string needs no escapes, which suits Windows paths.
// They cannot hold line breaks, which would let a folder name add settings.
const toml = text => /['\p{Cc}]/u.test(text) ? JSON.stringify(text).replaceAll('\x7f', '\\u007f') : `'${text}'`
function quote(text) {
  if (/^[\w./:@=\\-]+$/.test(text) && (process.platform === 'win32' || !text.includes('\\'))) return text
  if (process.platform !== 'win32') return `'${text.replaceAll("'", "'\\''")}'`
  // Only emit a command safe to paste into either cmd.exe or PowerShell.
  check(!/[%!$\x60"\p{Cc}\u201C-\u201F]/u.test(text),
    'Cannot safely quote this path in both Windows shells. Use bootstrap without --client for JSON settings.')
  return '"' + text + '"'
}
