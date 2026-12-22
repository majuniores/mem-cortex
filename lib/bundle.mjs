// Moving a memory between devices: one file, encrypted unless told otherwise.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { DECISION, HANDOFF, load } from './memory.mjs'
import { addIdentities, adoptId, checkMarker, directory, identities, projectId, scopeOf } from './project.mjs'
import { arrangeTasks, TASK } from './tasks.mjs'
import { check, isId, lineage, putAll, read, readAll, stat, validate, withLock, writeAtomic } from './store.mjs'

const BUNDLE_LIMIT = 256 * 1024 * 1024
const KINDS = { handoffs: HANDOFF, decisions: DECISION, tasks: TASK }
const format = 'mem-cortex-bundle'

function passphrase() {
  const value = process.env.MEM_CORTEX_PASSPHRASE
  check(!value || value.length >= 12, 'Use a MEM_CORTEX_PASSPHRASE of at least 12 characters')
  return value
}
// The cost settings are fixed by the version, so a file cannot choose them.
const keyFrom = (secret, salt) => scryptSync(secret, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 128 * 1024 * 1024 })

function pack(root, plain) {
  const secret = plain ? null : passphrase()
  check(plain || secret, 'Set MEM_CORTEX_PASSPHRASE to encrypt the file, or add --plain to write it unencrypted')
  load(root)
  const dir = directory(root)
  const records = Object.fromEntries(Object.entries(KINDS).map(([name, kind]) => [name, [...readAll(dir, kind).values()]]))
  const text = JSON.stringify({ format, version: 1, project: projectId(root), also: identities(root).slice(1), scope: scopeOf(root), records })
  if (!secret) return text + '\n'
  const salt = randomBytes(16), iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret, salt), iv)
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return JSON.stringify({ format: format + '-encrypted', version: 1, salt: salt.toString('base64'), iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }) + '\n'
}
function unpack(file, encrypted) {
  let bundle
  try { bundle = JSON.parse(read(file, BUNDLE_LIMIT)) } catch (error) {
    throw error instanceof SyntaxError ? new Error('Not a mem-cortex bundle') : error
  }
  const sealed = bundle?.format === format + '-encrypted' && bundle.version === 1
  if (sealed) {
    const secret = passphrase()
    check(secret, 'This file is encrypted. Set MEM_CORTEX_PASSPHRASE to read it.')
    try {
      const [salt, iv, tag, data] = ['salt', 'iv', 'tag', 'data'].map(key => Buffer.from(bundle[key], 'base64'))
      const decipher = createDecipheriv('aes-256-gcm', keyFrom(secret, salt), iv, { authTagLength: 16 })
      decipher.setAuthTag(tag)
      bundle = JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'))
    } catch { throw new Error('Wrong passphrase or damaged file') }
  }
  check(!encrypted || sealed, 'The file in the shared folder is not encrypted, so anyone could have changed it. If you wrote it with --plain, delete it or use --plain again.')
  check(bundle?.format === format && bundle.version === 1 && bundle.records && typeof bundle.records === 'object', 'Not a mem-cortex bundle')
  bundle.also ??= []
  check((bundle.project === null || isId(bundle.project)) && Array.isArray(bundle.also) && bundle.also.every(isId), 'This bundle has an invalid project identity')
  for (const name of Object.keys(bundle.records)) {
    check(Object.hasOwn(KINDS, name) && Array.isArray(bundle.records[name]), 'This bundle needs a newer mem-cortex: ' + name)
  }
  return bundle
}
function outside(root, dir) {
  const inside = path.relative(root, dir)
  return inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)
}
export function exportTo(root, target, { plain }) {
  const file = path.resolve(target)
  check(!plain || outside(root, fs.realpathSync(path.dirname(file))), 'Choose a folder outside the project, so notes are not published with it')
  check(!stat(file), 'That file already exists. Choose another name.')
  fs.writeFileSync(file, pack(root, plain), { flag: 'wx', mode: 0o600 })
  return { exported: file, encrypted: !plain }
}
export function importFrom(root, source, { anyProject, encrypted } = {}) {
  const bundle = unpack(path.resolve(source), encrypted)
  const from = bundle.scope ?? null
  check(from === scopeOf(root), 'This file holds ' + (from ? 'the shared memory ' + from + '. Import it with --scope ' + from : 'a project, not a shared memory'))
  return withLock(directory(root, true), () => {
    const dir = directory(root)
    // Reads the kinds one by one, because an interrupted import stops load.
    checkMarker(root)
    const plan = Object.entries(KINDS).map(([name, kind]) => {
      const merged = readAll(dir, kind, { partial: true })
      const known = new Set(merged.keys())
      for (const record of bundle.records[name] ?? []) {
        validate(kind, record)
        check(!merged.has(record.id) || isDeepStrictEqual(merged.get(record.id), record),
          'Refusing to import: a record differs from the local one with the same ID: ' + record.id)
        merged.set(record.id, record)
      }
      // Linked records come first, so an interrupted import never leaves a gap.
      const { order } = lineage(merged, kind.links)
      if (kind === TASK) arrangeTasks(merged)
      return { name, kind, known, fresh: order.filter(id => !known.has(id)).map(id => merged.get(id)) }
    })
    const mine = identities(root), theirs = [bundle.project, ...bundle.also].filter(Boolean)
    if (!theirs.some(id => mine.includes(id))) {
      const fresh = plan.every(p => !p.known.size)
      check(anyProject || (theirs.length && fresh),
        'This file comes from a different project. If you are sure they are the same, add --any-project.')
      if (theirs.length && (fresh || !mine.length)) adoptId(root, theirs[0])
    }
    addIdentities(root, theirs)
    putAll(dir, plan.flatMap(({ kind, fresh }) => fresh.map(record => ({ kind, record }))))
    return { added: Object.fromEntries(plan.map(p => [p.name, p.fresh.length])), status: load(root).state.status }
  })
}
// Merges with whatever the shared folder holds, then stores the union there.
export function sync(root, target, { plain }) {
  const id = projectId(root)
  check(id, 'This project has no identity yet. Run mem-cortex init --refresh first.')
  const shared = fs.realpathSync(path.resolve(target))
  check(outside(root, shared), 'Choose a folder outside the project, so notes are not published with it')
  const fileOf = name => path.join(shared, name + '.cortex')
  // Two devices writing at once must not drop each other's work. An import can
  // teach this memory another identity, whose file is then read as well.
  const received = withLock(shared, () => {
    const done = new Map()
    let next
    while ((next = identities(root).find(name => !done.has(name)))) {
      done.set(next, stat(fileOf(next)) ? importFrom(root, fileOf(next), { encrypted: !plain }).added : null)
    }
    const text = pack(root, plain)
    for (const [name, added] of done) if (added || name === id) writeAtomic(fileOf(name), text)
    const all = [...done.values()].filter(Boolean)
    return all.length ? Object.fromEntries(Object.keys(KINDS).map(kind => [kind, all.reduce((sum, added) => sum + added[kind], 0)])) : null
  })
  const mine = identities(root).map(name => name + '.cortex')
  const others = fs.readdirSync(shared).filter(name => name.endsWith('.cortex') && !mine.includes(name))
  return { synced: fileOf(id), encrypted: !plain, received, status: load(root).state.status,
    ...(others.length && !received ? { notice: 'This folder also holds other memories. If one of them is this project on another device, import it here first with --any-project: ' + others.join(', ') } : {}) }
}
