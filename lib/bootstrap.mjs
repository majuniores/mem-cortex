// Prepares a folder and prints the settings each client needs. It never edits
// another application's configuration.
import path from 'node:path'
import { load } from './memory.mjs'
import { init } from './project.mjs'
import { fold } from './store.mjs'

export function bootstrap(cli, { write = false } = {}) {
  const { root, project } = init({ agents: true })
  const name = 'mem-cortex-' + (fold(path.basename(root)).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project')
  // Desktop applications often start without the shell's PATH.
  const command = process.execPath
  const args = [cli, 'mcp', root, ...(write ? ['--write'] : [])]
  return { root, project, status: load(root).state.status, write,
    clients: {
      json: { mcpServers: { [name]: { command, args } } },
      codex_toml: `[mcp_servers.${name}]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`,
      claude_code: ['claude', 'mcp', 'add', name, '--', command, ...args].map(part => /^[\w./:@-]+$/.test(part) ? part : JSON.stringify(part)).join(' ')
    },
    next: ['Use clients.json in Claude Desktop, Cursor and LM Studio, codex_toml in Codex and claude_code in a terminal.',
      'Restart the client, then ask: is there a Cortex here? Read it before starting.'] }
}
