// Moving a memory between devices: one file, encrypted unless told otherwise.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { DECISION, HANDOFF, load } from './memory.mjs'
import { adoptId, checkMarker, directory, projectId } from './project.mjs'
import { arrangeTasks, TASK } from './tasks.mjs'
import { check, IMPORTING, isId, lineage, putRecord, read, readAll, stat, validate, withLock, writeAtomic } from './store.mjs'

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
  const text = JSON.stringify({ format, version: 1, project: projectId(root), records })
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
  check(bundle.project === null || isId(bundle.project), 'This bundle has an invalid project identity')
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
    // From here on both devices share one identity, so sync finds one file.
    if (!bundle.project || bundle.project !== projectId(root)) {
      check(anyProject || (bundle.project && plan.every(p => !p.known.size)),
        'This file comes from a different project. If you are sure they are the same, add --any-project.')
      if (bundle.project) adoptId(root, bundle.project)
    }
    if (plan.some(p => p.fresh.length)) fs.writeFileSync(path.join(dir, IMPORTING), '', { mode: 0o600 })
    for (const { kind, fresh } of plan) for (const record of fresh) putRecord(dir, kind, record)
    fs.rmSync(path.join(dir, IMPORTING), { force: true })
    return { added: Object.fromEntries(plan.map(p => [p.name, p.fresh.length])), status: load(root).state.status }
  })
}
// Merges with whatever the shared folder holds, then stores the union there.
export function sync(root, target, { plain }) {
  const id = projectId(root)
  check(id, 'This project has no identity yet. Run mem-cortex init --refresh first.')
  const shared = fs.realpathSync(path.resolve(target))
  check(outside(root, shared), 'Choose a folder outside the project, so notes are not published with it')
  const file = path.join(shared, id + '.cortex')
  // Two devices writing at once must not drop each other's work.
  const received = withLock(shared, () => {
    const added = stat(file) ? importFrom(root, file, { encrypted: !plain }).added : null
    writeAtomic(file, pack(root, plain))
    return added
  })
  const others = fs.readdirSync(shared).filter(name => name.endsWith('.cortex') && name !== id + '.cortex')
  return { synced: file, encrypted: !plain, received, status: load(root).state.status,
    ...(others.length && !received ? { notice: 'This folder also holds other memories. If one of them is this project on another device, import it here first with --any-project: ' + others.join(', ') } : {}) }
}
