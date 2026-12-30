// Prepares a folder and prints the settings each client needs. It never edits
// another application's configuration.
import { createHash } from 'node:crypto'
import path from 'node:path'
import { load } from './memory.mjs'
import { init } from './project.mjs'
import { check, fold } from './store.mjs'

export const CLIENTS = ['claude-desktop', 'cursor', 'lm-studio', 'codex', 'claude-code', 'chatgpt-desktop', 'antigravity', 'all']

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
  const desktop = JSON.stringify(json, null, 2) + '\n'
  const codex = `[mcp_servers.${name}]\ncommand = ${toml(command)}\nargs = [${args.map(toml).join(', ')}]\n` + (home ? `env = { MEM_CORTEX_HOME = ${toml(home)} }\n` : '')
  // Quote only for clients that need a shell command. Some valid Windows
  // paths can only be represented safely in the JSON and TOML formats.
  const claude = () => ['claude', 'mcp', 'add', name, ...(home ? ['-e', 'MEM_CORTEX_HOME=' + home] : []), '--', command, ...args].map(quote).join(' ') + '\n'
  if (client === 'codex' || client === 'chatgpt-desktop') return codex
  if (client === 'claude-code') return claude()
  if (client === 'all') return [
    `Server ${name} (${write ? 'read and write' : 'read only'}). Merge each entry into the existing settings. Keep other servers.\n`,
    'Claude Desktop (claude_desktop_config.json), Google Antigravity (mcp_config.json), Cursor and LM Studio\n' + desktop,
    'Codex and ChatGPT Desktop on the same local host (one entry in ~/.codex/config.toml)\n' + codex,
    'Claude Code (run in the project folder)\n' + claude(),
    'Restart each client. Call cortex_resume and compare project.id and project.path before sharing work.\n'
  ].join('\n')
  if (client) return desktop
  return { root, project, status: load(root).state.status, write, ...(skipped ? { skipped } : {}), ...(notice ? { notice } : {}),
    settings: json,
    next: ['Merge settings into Claude Desktop, Antigravity, Cursor or LM Studio. For all formats including Codex, ChatGPT Desktop and Claude Code, run: mem-cortex bootstrap --client all' + (write ? ' --write' : ''),
      'Restart the client, then ask: is there a Cortex here? Read it before starting.'] }
}
// A TOML literal string needs no escapes, which suits Windows paths.
// They cannot hold line breaks, which would let a folder name add settings.
const toml = text => /['\p{Cc}]/u.test(text) ? JSON.stringify(text).replaceAll('\x7f', '\\u007f') : `'${text}'`
function quote(text) {
  check(!/\p{Cc}/u.test(text), 'Cannot print a shell command with control characters. Use bootstrap without --client for JSON settings.')
  if (/^[\w./:@=\\-]+$/.test(text) && (process.platform === 'win32' || !text.includes('\\'))) return text
  if (process.platform !== 'win32') return `'${text.replaceAll("'", "'\\''")}'`
  // Only emit a command safe to paste into either cmd.exe or PowerShell.
  check(!/[%!$\x60"\p{Cc}\u201C-\u201F]/u.test(text),
    'Cannot safely quote this path in both Windows shells. Use bootstrap without --client for JSON settings.')
  return '"' + text + '"'
}
