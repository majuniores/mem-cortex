// Which shared memories a project may read. Stored privately with the project,
// because an organization name can reveal a client. Only the CLI changes it.
import path from 'node:path'
import { directory, openScope, scopeRoot } from './project.mjs'
import { check, folder, read, splitList, stat, withLock, writeAtomic } from './store.mjs'

const rank = link => link.scope === 'global' ? 1 : 0

export function readLinks(dir) {
  const config = dir && folder(path.join(dir, 'config'))
  const file = config && path.join(config, 'links.json')
  if (!file || !stat(file)) return []
  let data
  try { data = JSON.parse(read(file)) } catch { throw new Error('Unreadable links.json') }
  check(data?.version === 1 && Array.isArray(data.links), 'Invalid links.json')
  for (const link of data.links) {
    scopeRoot(String(link?.scope))
    check(link.topics === undefined || (Array.isArray(link.topics) && link.topics.length &&
      link.topics.every(topic => typeof topic === 'string')), 'Invalid links.json')
  }
  return data.links.sort((a, b) => rank(a) - rank(b))
}
function change(root, update) {
  return withLock(directory(root, true), () => {
    const dir = directory(root)
    const links = update(readLinks(dir))
    writeAtomic(path.join(folder(path.join(dir, 'config'), true), 'links.json'), JSON.stringify({ version: 1, links }, null, 2) + '\n')
    return { links: readLinks(dir) }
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
