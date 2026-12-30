#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { bootstrap, CLIENTS } from './lib/bootstrap.mjs'
import { fit } from './lib/budget.mjs'
import { exportTo, importFrom, sync } from './lib/bundle.mjs'
import { importChats } from './lib/chats.mjs'
import { connect, CONNECTS, disconnect } from './lib/connect.mjs'
import { doctor } from './lib/doctor.mjs'
import { link, readLinks, unlink } from './lib/links.mjs'
import { serve } from './lib/mcp.mjs'
import { activity, approve, decide, decisions, listTasks, load, revoke, save, search } from './lib/memory.mjs'
import { openPanel } from './lib/panel.mjs'
import { checkMarker, discover, init, openScope, projectId } from './lib/project.mjs'
import { searchMeaning } from './lib/semantic.mjs'
import { check } from './lib/store.mjs'
import { addTask, updateTask } from './lib/tasks.mjs'
import { accept } from './lib/trust.mjs'

const self = fs.realpathSync(fileURLToPath(import.meta.url))

// Each command lists its usage, how many plain words it takes and its switches.
// Everything else on the line must be --field value.
const commands = {
  init: { usage: 'init [--agents] [--refresh] [--new-identity] [--scope global|org:NAME]', flags: ['agents', 'refresh', 'new-identity'], rootless: true,
    run: (_, __, { scope, ...rest }) => init({ scope, ...only(rest, ['agents', 'refresh', 'new-identity']) }) },
  bootstrap: { usage: `bootstrap [--write] [--client ${CLIENTS.join('|')}]`, flags: ['write'], rootless: true,
    run: (_, __, rest) => bootstrap(self, only(rest, ['write', 'client'])) },
  connect: { usage: `connect [--write | --check] [--client ${CONNECTS.join('|')}]`, flags: ['write', 'check'], rootless: true,
    run: (_, __, rest) => report(connect(self, only(rest, ['write', 'check', 'client']))) },
  disconnect: { usage: `disconnect [--client ${CONNECTS.join('|')}]`, rootless: true,
    run: (_, __, rest) => report(disconnect(self, only(rest, ['client']))) },
  discover: { usage: 'discover', rootless: true, run(_, __, options) {
    only(options, [])
    const root = discover()
    return { found: Boolean(root), root, project: root && projectId(root) }
  } },
  resume: { usage: 'resume [--budget TOKENS]', run: (root, _, rest) => fit(load(root).state, only(rest, ['budget']).budget, 2) },
  handoff: { usage: 'handoff --base <base from resume> --agent NAME --goal TEXT --done TEXT --next TEXT [--evidence TEXT] [--decisions TEXT] [--blockers TEXT] [--artifacts TEXT]',
    run: (root, _, rest) => save(root, rest) },
  decide: { usage: 'decide --agent NAME --topic TEXT --decision TEXT --source TEXT [--reason TEXT] [--status proposed|approved|revoked] [--supersedes ID,ID]',
    run: (root, _, rest) => decide(root, rest) },
  approve: { usage: 'approve PROPOSAL_ID --agent NAME --source TEXT [--replaces ID,ID]', words: 1,
    run: (root, [id], rest) => approve(root, id, only(rest, ['agent', 'source', 'replaces'])) },
  revoke: { usage: 'revoke DECISION_ID --agent NAME --source TEXT [--reason TEXT]', words: 1,
    run: (root, [id], rest) => revoke(root, id, only(rest, ['agent', 'source', 'reason'])) },
  decisions: { usage: 'decisions', run: (root, _, rest) => only(rest, []) && decisions(root) },
  activity: { usage: 'activity [--since 7d|36h|YYYY-MM-DD] [--agent NAME]', run: (root, _, rest) => activity(root, rest) },
  search: { usage: 'search TERM... [--semantic]', words: [1, Infinity], flags: ['semantic'], async run(root, words, rest) {
    const query = words.join(' ')
    const { semantic } = only(rest, ['semantic'])
    return { ...search(root, query), ...(semantic ? { semantic: await searchMeaning(root, query) } : {}) }
  } },
  tasks: { usage: 'tasks [--all]', flags: ['all'], run: (root, _, rest) => listTasks(root, only(rest, ['all'])) },
  task: { usage: 'task add --agent NAME --title TEXT [--assignee NAME] [--files A,B] [--depends ID,ID] [--note TEXT] | task claim|done|release|cancel ID --agent NAME [--take-over] [--files A,B] [--note TEXT]',
    words: [1, 2], flags: ['take-over'], run(root, [action, task], { 'take-over': takeOver, ...rest }) {
      if (action === 'add') return check(!task && !takeOver, 'Use mem-cortex ' + commands.task.usage) ?? addTask(root, rest)
      check(task, 'Use mem-cortex ' + commands.task.usage)
      return updateTask(root, { ...rest, task, action, takeOver })
    } },
  link: { usage: 'link global|org:NAME [--topics A,B]', words: 1, run: (root, [scope], rest) => link(root, scope, only(rest, ['topics']),
    load(openScope(scope)).state.decisions.in_force.map(r => r.topic)) },
  unlink: { usage: 'unlink global|org:NAME', words: 1, run: (root, [scope], rest) => only(rest, []) && unlink(root, scope) },
  links: { usage: 'links', run: (root, _, rest) => only(rest, []) && { links: readLinks(root) } },
  trust: { usage: 'trust [ID,ID] [--preview | --confirm REVISION]', words: [0, 1], flags: ['preview'], run: (root, [ids], rest) => accept(root, ids, only(rest, ['preview', 'confirm'])) },
  doctor: { usage: 'doctor', run: (root, _, rest) => only(rest, []) && report(doctor(root)) },
  'import-chats': { usage: 'import-chats conversations.json --match WORDS | --ids ID,ID | --all [--preview]', words: 1, flags: ['all', 'preview'],
    run: (root, [file], rest) => importChats(root, file, only(rest, ['match', 'ids', 'all', 'preview'])) },
  panel: { usage: 'panel [--port NUMBER]', run: (root, _, rest) => openPanel(root, only(rest, ['port'])) },
  export: { usage: 'export FILE [--plain]', words: 1, flags: ['plain'], run: (root, [file], rest) => exportTo(root, file, only(rest, ['plain'])) },
  import: { usage: 'import FILE [--any-project] [--allow-credentials]', words: 1, flags: ['any-project', 'allow-credentials'],
    run: (root, [file], rest) => importFrom(root, file, { anyProject: only(rest, ['any-project', 'allow-credentials'])['any-project'], allowCredentials: rest['allow-credentials'] }) },
  sync: { usage: 'sync FOLDER [--plain]', words: 1, flags: ['plain'], run: (root, [folder], rest) => sync(root, folder, only(rest, ['plain'])) }
}
const usage = [...Object.values(commands).map(c => 'mem-cortex ' + c.usage), 'mem-cortex mcp /absolute/project/path [--write]',
  'Commands that read or write a memory also accept --scope global|org:NAME']

// Scripts can tell from the exit code that something needs attention.
function report(result) {
  if (!result.ok) process.exitCode = 1
  return result
}
function only(options, allowed) {
  const extra = Object.keys(options).find(key => !allowed.includes(key))
  check(!extra, 'Unknown option --' + extra)
  return options
}
function parse(command, args) {
  const words = []
  const options = Object.create(null)
  const rest = [...args]
  while (rest.length) {
    const part = rest.shift()
    if (!part.startsWith('--')) { words.push(part); continue }
    const [, key, attached] = /^--([^=]*)(?:=([\s\S]*))?$/.exec(part)
    check(!Object.hasOwn(options, key), 'Use --' + key + ' once')
    if (command.flags?.includes(key)) {
      check(attached === undefined, '--' + key + ' takes no value')
      options[key] = true
    } else {
      check(attached !== undefined || rest.length, 'Missing a value after --' + key + '. Use: mem-cortex ' + command.usage)
      options[key] = attached ?? rest.shift()
    }
  }
  const [least, most = least] = [command.words ?? 0].flat()
  check(words.length >= least && words.length <= most, 'Use: mem-cortex ' + command.usage)
  return { words, options }
}
function main([name, ...args]) {
  if (!name || ['-h', '--help', 'help'].includes(name)) return { usage }
  if (name === 'mcp') {
    check(args[0] && path.isAbsolute(args[0]) && (args.length === 1 || (args.length === 2 && args[1] === '--write')),
      'Use mcp /absolute/project/path [--write]')
    const root = fs.realpathSync(args[0])
    checkMarker(root)
    return serve(root, args[1] === '--write')
  }
  check(Object.hasOwn(commands, name), 'Unknown command. See --help.')
  const command = commands[name]
  if (args.includes('--help')) return { usage: 'mem-cortex ' + command.usage }
  const { words, options } = parse(command, args)
  if (command.rootless) return command.run(null, words, options)
  const { scope, ...rest } = options
  const root = scope === undefined ? discover() : openScope(scope)
  check(root, 'No mem-cortex project. Run init at the intended root.')
  return command.run(root, words, rest)
}
// Records are untrusted, so none may send commands to the terminal or reorder text.
const unsafe = /(?!\n)[\p{Cc}\p{Bidi_Control}]/gu
try {
  const output = await main(process.argv.slice(2))
  if (typeof output === 'string') process.stdout.write(output)
  else if (output !== undefined) console.log(JSON.stringify(output, null, 2).replace(unsafe, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')))
} catch (error) {
  console.error('mem-cortex: ' + error.message.replace(unsafe, ''))
  process.exitCode = 1
}
