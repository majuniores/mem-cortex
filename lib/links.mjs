// Which shared memories a project may read. Only the CLI changes it.
import fs from 'node:fs'
import path from 'node:path'
import { directory, linksFile, openScope, scopeRoot } from './project.mjs'
import { check, read, splitList, stat, withLock, writeAtomic } from './store.mjs'

const rank = link => link.scope === 'global' ? 1 : 0

export function readLinks(root) {
  const file = linksFile(root)
  if (!file || !stat(file)) return []
  let data
  try { data = JSON.parse(read(file)) } catch { throw new Error('Unreadable links: ' + file) }
  check(data?.version === 1 && Array.isArray(data.links), 'Invalid links: ' + file)
  for (const link of data.links) {
    scopeRoot(String(link?.scope))
    check(link.topics === undefined || (Array.isArray(link.topics) && link.topics.length &&
      link.topics.every(topic => typeof topic === 'string')), 'Invalid links: ' + file)
  }
  check(data.links.filter(l => l.scope !== 'global').length <= 1, 'A project can belong to one organization only')
  return data.links.sort((a, b) => rank(a) - rank(b))
}
// The project had links, but not in the home in use now.
export function linksMissing(root) {
  const file = linksFile(root)
  return Boolean(file && !stat(file))
}
function change(root, update) {
  return withLock(directory(root, true), () => {
    const links = update(readLinks(root))
    const file = linksFile(root, true)
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    writeAtomic(file, JSON.stringify({ version: 1, project: root, links }, null, 2) + '\n')
    return { links: readLinks(root) }
  })
}
export function link(root, scope, { topics } = {}) {
  check(openScope(scope) !== root, 'A memory cannot link to itself')
  const list = splitList(topics)
  check(topics === undefined || list.length, 'Name at least one topic, or leave --topics out')
  return change(root, links => {
    const org = links.find(l => l.scope !== 'global' && l.scope !== scope)
    check(scope === 'global' || !org, 'This project already belongs to ' + org?.scope + '. Unlink it first, so that two organizations never mix.')
    return [...links.filter(l => l.scope !== scope), { scope, ...(list.length ? { topics: list } : {}) }]
  })
}
export function unlink(root, scope) {
  scopeRoot(scope)
  return change(root, links => links.filter(l => l.scope !== scope))
}
