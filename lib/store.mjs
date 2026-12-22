// Files and append-only records. Knows nothing about what a record means.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { findSecret } from './secrets.mjs'

export const RECORD_LIMIT = 262144
export const TEXT_LIMIT = 4096
const LOCK_STALE_MS = 30000
const LOCK_WAIT_MS = 5000
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function check(ok, reason) {
  if (!ok) throw new Error(reason)
}
export function onlyFields(data, allowed) {
  const extra = Object.keys(data).find(key => !allowed.includes(key))
  check(extra === undefined, 'Unknown field: ' + extra + '. Use: ' + allowed.join(', '))
}
export const isId = value => typeof value === 'string' && uuid.test(value)
export const stat = file => fs.lstatSync(file, { throwIfNoEntry: false })
export const fold = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
// Invisible characters must not make one topic look like two.
export const topicKey = topic => fold(topic).replace(/\p{Cf}/gu, '').trim().replace(/\s+/g, ' ')
export const splitList = text => [...new Set((text ?? '').split(',').map(part => part.trim()).filter(Boolean))]
export const cleanId = id => typeof id === 'string' ? id.trim().toLowerCase() : id
export const newest = records => [...records].sort((a, b) => b.time.localeCompare(a.time))

export function read(file, limit = RECORD_LIMIT) {
  const info = stat(file)
  check(info, 'File not found: ' + file)
  check(info.isFile() && info.nlink === 1 && info.size <= limit, 'Unsafe or oversized file: ' + path.basename(file))
  return fs.readFileSync(file, 'utf8')
}
export function folder(dir, create) {
  if (!stat(dir) && create) fs.mkdirSync(dir, { mode: 0o700 })
  if (!stat(dir)) return null
  check(stat(dir).isDirectory() && fs.realpathSync(dir) === dir, 'Unsafe memory directory')
  return dir
}
// Replaces or creates a private file in one step, so readers never see half of it.
export function writeAtomic(target, text) {
  const temp = target + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600 })
  try { fs.renameSync(temp, target) } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
}

// A kind says where its records live, which field links to earlier records,
// which text fields exist (the first `required` are mandatory) and what else
// must hold. Every kind shares the ID, version, time and size rules.
export function validate(kind, r) {
  check(r && r.version === 1 && isId(r.id), 'Invalid v1 record')
  for (const list of [kind.links, ...(kind.lists ?? [])]) {
    check(Array.isArray(r[list]) && r[list].every(isId) && new Set(r[list]).size === r[list].length, 'Invalid list: ' + list)
  }
  check(typeof r.time === 'string' && r.time.length === 24 && !isNaN(new Date(r.time)) &&
    new Date(r.time).toISOString() === r.time, 'Invalid UTC date')
  const known = ['id', 'version', 'time', kind.links, ...(kind.lists ?? []), ...(kind.extra ?? []), ...kind.texts]
  for (const key of Object.keys(r)) check(known.includes(key), 'Unknown record property')
  for (const [i, key] of kind.texts.entries()) {
    if (i >= kind.required && !Object.hasOwn(r, key)) continue
    const v = r[key]
    check(typeof v === 'string' && v.trim(), 'Missing or invalid ' + key)
    const length = [...v].length
    check(length <= TEXT_LIMIT, `${key} is too long (${length} of ${TEXT_LIMIT} characters). Summarize it and point to a file for the details.`)
  }
  kind.check?.(r)
}
// Present while an import is writing. What is there may be only part of it.
const IMPORTING = '.importing'
const interrupted = 'An import is running or was interrupted. Run the same import again to finish it. To keep only what arrived, delete .mem-cortex/' + IMPORTING
// Writes records as one import. The notice lists what is still to come, so only
// the import that brings it can take the notice away.
export function putAll(dir, records) {
  const notice = path.join(dir, IMPORTING)
  const nameOf = (kind, id) => (kind.dir ? kind.dir + '/' : '') + id + '.json'
  let pending = []
  try { pending = JSON.parse(read(notice, 64 * 1024 * 1024)) } catch {} // Absent, or empty.
  if (!records.length && !pending.length) return fs.rmSync(notice, { force: true })
  pending = [...new Set([...pending, ...records.map(({ kind, record }) => nameOf(kind, record.id))])]
  writeAtomic(notice, JSON.stringify(pending))
  for (const { kind, record } of records) putRecord(dir, kind, record)
  check(pending.every(name => typeof name === 'string' && stat(path.join(dir, name))), interrupted)
  fs.rmSync(notice, { force: true })
}
export function readAll(dir, kind, { partial = false } = {}) {
  check(partial || !dir || !stat(path.join(dir, IMPORTING)), interrupted)
  const records = new Map()
  const from = dir && (kind.dir ? folder(path.join(dir, kind.dir)) : dir)
  for (const name of from ? fs.readdirSync(from).sort() : []) {
    if (!name.endsWith('.json')) continue
    try {
      const r = JSON.parse(read(path.join(from, name)))
      validate(kind, r)
      check(name === r.id + '.json', 'Record ID mismatch. If this is a copy made by a sync tool, move it elsewhere')
      records.set(r.id, r)
    } catch (error) {
      const reason = error instanceof SyntaxError ? 'Not valid JSON' : error.message
      throw new Error(reason + ' (file .mem-cortex/' + (kind.dir ? kind.dir + '/' : '') + name + ')')
    }
  }
  return records
}
// Returns every ID another record links to, and an order in which each record
// comes after the ones it links to. Rejects cycles and gaps. Iterative, so a
// long history cannot exhaust the stack.
export function lineage(records, links) {
  const used = new Set()
  const order = []
  const state = new Map()
  for (const start of records.keys()) {
    const stack = [start]
    while (stack.length) {
      const id = stack.at(-1)
      if (state.get(id) === 'done') { stack.pop(); continue }
      check(records.has(id), 'Cycle or missing record in ' + links)
      if (state.get(id) === 'open') {
        state.set(id, 'done')
        order.push(id)
        stack.pop()
        continue
      }
      state.set(id, 'open')
      for (const link of records.get(id)[links]) {
        used.add(link)
        check(state.get(link) !== 'open', 'Cycle or missing record in ' + links)
        if (state.get(link) !== 'done') stack.push(link)
      }
    }
  }
  return { used, order }
}
export function writeRecord(dir, kind, record) {
  validate(kind, record)
  for (const key of kind.texts) {
    const secret = findSecret(record[key] ?? '')
    check(!secret, 'Refusing to save: ' + key + ' looks like it contains a credential (' + secret + '). Remove it and try again.')
  }
  putRecord(dir, kind, record)
}
export function putRecord(dir, kind, record) {
  const json = JSON.stringify(record, null, 2) + '\n'
  check(Buffer.byteLength(json) <= RECORD_LIMIT, 'Record too large')
  writeAtomic(path.join(kind.dir ? folder(path.join(dir, kind.dir), true) : dir, record.id + '.json'), json)
}
// Serializes writers on this machine between reading the state and writing.
// If a stale lock is ever taken over twice, the worst case is two siblings,
// which readers already report as a conflict.
export function withLock(dir, work) {
  const lock = path.join(dir, '.lock')
  const token = randomUUID()
  const deadline = Date.now() + LOCK_WAIT_MS
  while (true) {
    try {
      fs.writeFileSync(lock, token, { flag: 'wx', mode: 0o600 })
      break
    } catch (error) {
      // Windows reports EPERM while another process is deleting the file.
      if (error.code !== 'EEXIST' && !(process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code))) throw error
    }
    const held = stat(lock)
    if (held && Math.abs(Date.now() - held.mtimeMs) > LOCK_STALE_MS) {
      fs.rmSync(lock, { force: true })
      continue
    }
    check(Date.now() < deadline, 'Another writer is using this memory. Try again.')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15)
  }
  try { return work() } finally {
    try { if (fs.readFileSync(lock, 'utf8') === token) fs.rmSync(lock, { force: true }) } catch {}
  }
}
