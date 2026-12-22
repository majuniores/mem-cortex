// Which shared memories a project may read. Only the CLI changes it.
import fs from 'node:fs'
import path from 'node:path'
import { directory, inUseAt, linksFile, openScope, scopeOf, scopeRoot } from './project.mjs'
import { check, read, stat, topicKey, withLock, writeAtomic } from './store.mjs'

const rank = link => link.scope === 'global' ? 1 : 0

function readFile(file) {
  try { return JSON.parse(read(file)) } catch { throw new Error('Unreadable links: ' + file) }
}
// A copied folder brings the token of the original, whose links it must neither
// use nor change.
function borrowed(root) {
  const file = linksFile(root)
  return Boolean(file && stat(file) && inUseAt(readFile(file)?.project, root, '.links'))
}
// An organization may read global. Anything else would carry the rules of one
// organization to another, or to every project.
const mayLink = (root, scope) => !scopeOf(root) || (scopeOf(root) !== 'global' && scope === 'global')
export function readLinks(root) {
  const file = linksFile(root)
  if (!file || !stat(file) || borrowed(root)) return []
  const data = readFile(file)
  check(data?.version === 1 && Array.isArray(data.links), 'Invalid links: ' + file)
  for (const link of data.links) {
    scopeRoot(String(link?.scope))
    check(link.topics === undefined || (Array.isArray(link.topics) && link.topics.length &&
      link.topics.every(topic => typeof topic === 'string')), 'Invalid links: ' + file)
  }
  check(data.links.filter(l => l.scope !== 'global').length <= 1, 'A project can belong to one organization only')
  return data.links.filter(l => mayLink(root, l.scope)).sort((a, b) => rank(a) - rank(b))
}
// The project had links, but not in the home in use now.
export function linksMissing(root) {
  const file = linksFile(root)
  return Boolean(file && !stat(file))
}
function change(root, update) {
  return withLock(directory(root, true), () => {
    const links = update(readLinks(root))
    if (borrowed(root)) fs.rmSync(path.join(directory(root), '.links'))
    const file = linksFile(root, true)
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    writeAtomic(file, JSON.stringify({ version: 1, project: root, links }, null, 2) + '\n')
    return { links: readLinks(root) }
  })
}
// A topic may contain a comma, so the longest part that names one comes first.
function pick(text, topics) {
  const parts = (text ?? '').split(',')
  const found = []
  for (let i = 0, next; i < parts.length; i = next) {
    for (next = parts.length; next > i + 1 && !topics.has(topicKey(parts.slice(i, next).join(','))); next--);
    found.push(parts.slice(i, next).join(',').trim())
  }
  return [...new Set(found.filter(Boolean))]
}
// known holds the topics in force in that memory.
export function link(root, scope, { topics } = {}, known = []) {
  check(openScope(scope) !== root, 'A memory cannot link to itself')
  check(mayLink(root, scope), scopeOf(root) + ' cannot link to ' + scope + ', so that organizations never mix')
  const keys = new Set(known.map(topicKey))
  const list = pick(topics, keys)
  check(topics === undefined || list.length, 'Name at least one topic, or leave --topics out')
  const unknown = list.filter(topic => !keys.has(topicKey(topic)))
  const result = change(root, links => {
    const org = links.find(l => l.scope !== 'global' && l.scope !== scope)
    check(scope === 'global' || !org, 'This project already belongs to ' + org?.scope + '. Unlink it first, so that two organizations never mix.')
    return [...links.filter(l => l.scope !== scope), { scope, ...(list.length ? { topics: list } : {}) }]
  })
  return { ...result, ...(unknown.length ? { warning: 'No decision in force there has these topics, so they bring nothing now: ' + unknown.join(', ') + '. Topics there: ' + (known.join(', ') || 'none') } : {}) }
}
export function unlink(root, scope) {
  scopeRoot(scope)
  if (!readLinks(root).some(l => l.scope === scope)) return { links: readLinks(root) }
  return change(root, links => links.filter(l => l.scope !== scope))
}
