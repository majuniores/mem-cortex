#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { serve } from './lib/mcp.mjs'
import { activity, decide, decisions, load, save, search } from './lib/memory.mjs'
import { checkMarker, discover, init } from './lib/project.mjs'
import { check } from './lib/store.mjs'

const usage = ['mem-cortex init [--agents]', 'mem-cortex discover', 'mem-cortex resume',
  'mem-cortex handoff --base <base from resume> --agent NAME --goal TEXT --done TEXT --next TEXT [--evidence TEXT] [--decisions TEXT] [--blockers TEXT] [--artifacts TEXT]',
  'mem-cortex decide --agent NAME --topic TEXT --decision TEXT --source TEXT [--reason TEXT] [--status proposed|approved|revoked] [--supersedes ID,ID]',
  'mem-cortex decisions', 'mem-cortex activity [--since 7d|36h|YYYY-MM-DD] [--agent NAME]',
  'mem-cortex search TERM', 'mem-cortex mcp /absolute/project/path [--write]']

function options(args) {
  const data = Object.create(null)
  const rest = [...args]
  while (rest.length) {
    const key = rest.shift()
    check(key.startsWith('--') && rest.length && !Object.hasOwn(data, key.slice(2)), 'Use --field value once per field')
    data[key.slice(2)] = rest.shift()
  }
  return data
}
function main([cmd, ...args]) {
  if (!cmd || ['-h', '--help', 'help'].includes(cmd)) return { usage }
  if (cmd === 'init') {
    check(!args.length || (args.length === 1 && args[0] === '--agents'), 'Use init [--agents]')
    return init(args.length > 0)
  }
  if (cmd === 'mcp') {
    check(args[0] && path.isAbsolute(args[0]) && (args.length === 1 || (args.length === 2 && args[1] === '--write')),
      'Use mcp /absolute/project/path [--write]')
    const root = fs.realpathSync(args[0])
    checkMarker(root)
    return serve(root, args[1] === '--write')
  }
  const root = discover()
  if (cmd === 'discover') return { found: Boolean(root), root }
  check(root, 'No mem-cortex project. Run init at the intended root.')
  if (cmd === 'search') return search(root, args.join(' '))
  if (cmd === 'resume') return load(root).state
  if (cmd === 'decisions') return decisions(root)
  const commands = { handoff: save, decide, activity }
  check(Object.hasOwn(commands, cmd), 'Unknown command. See --help.')
  return commands[cmd](root, options(args))
}
try {
  const output = await main(process.argv.slice(2))
  if (output !== undefined) console.log(JSON.stringify(output, null, 2))
} catch (error) {
  console.error('mem-cortex: ' + error.message)
  process.exitCode = 1
}
