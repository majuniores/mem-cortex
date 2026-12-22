// Files and append-only records. Knows nothing about what a record means.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { findSecret } from './secrets.mjs'

export const RECORD_LIMIT = 262144
export const TEXT_LIMIT = 4096
const LOCK_STALE_MS = 30000
// A slow writer that is still running keeps its lock for longer. Not forever,
// because the system may give its number to another process.
const LOCK_BUSY_MS = 600000
const LOCK_WAIT_MS = 5000
const uuidText = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const uuid = new RegExp(`^${uuidText}$`)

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
// Cyrillic and Greek letters drawn like Latin ones. Capitals differ from small
// letters: a Greek capital nu looks like N, a small one like v.
const twins = new Map([...'АВЕЅІЈКМНОРСТУХаеѕіјкорсухԁɡΑΒΕΖΗΙΚΜΝΟΡΤΥΧαικνορυχϲһԛԝӏ']
  .map((c, i) => [c, 'ABESIJKMHOPCTYXaesijkopcyxdgABEZHIKMNOPTYXaikvopuxchqwl'[i]]))
// Accents are ignored. Marks that make another letter are not: those of Japanese,
// Hindi or Thai, and the marks distinguishing Cyrillic и, й and ӥ.
const accents = /(?![\u3099\u309A])(?!(?<=[иИ])[\u0306\u0308])(?=\p{M})[\p{Script=Inherited}\p{Script=Hebrew}]/gu
// Programs and models write these in the place of the ones on the keyboard.
const typed = topic => topic.replace(/[\u2010-\u2015\u2212\uFE63\uFF0D]/g, '-').replace(/[\u2018-\u201B\u02BC\u2032\u00B4`]/g, "'").replace(/[\u201C-\u201F\u2033]/g, '"')
const plain = topic => typed(topic).normalize('NFKD').replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu, '').replace(accents, '').trim().replace(/\s+/g, ' ')
// Reconstruct the grouping used through 0.7.2 only for the migration notice.
export function legacyTopicKeys(topic) {
  const text = topic.normalize('NFKD').replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\p{M}]/gu, '').trim().replace(/\s+/g, ' ')
  return { key: wordKey(text), look: latin(text).toLowerCase() }
}
const latin = text => text.replace(/\P{ASCII}/gu, c => twins.get(c) ?? c)
// Invisible characters, or a letter of another alphabet inside a Latin word, must
// not make one topic look like two. A word written wholly in another alphabet is
// a word of its own.
const wordKey = text => text.replace(/\S+/g, word => /[a-z]/i.test(word) ? latin(word) : word).toLowerCase()
export const topicKey = topic => wordKey(plain(topic))
// What a person sees, whatever the alphabet.
export const topicLook = topic => latin(plain(topic)).toLowerCase()
// Recognizes the content of a record, however the file is laid out.
export const digestOf = record => createHash('sha256').update(JSON.stringify(record)).digest('hex').slice(0, 32)
// Marks the stand-in for a record that was lost for good.
export const LOST = { agent: 'mem-cortex', source: 'This record was lost, and the user accepted it with mem-cortex trust' }
export const isLost = r => r.agent === LOST.agent && [r.source, r.goal, r.title].includes(LOST.source)
export const splitList = text => [...new Set((text ?? '').split(',').map(part => part.trim()).filter(Boolean))]
export const cleanId = id => typeof id === 'string' ? id.trim().toLowerCase() : id
// Cuts without leaving half of a character that takes two units, like an emoji.
export const clip = (text, limit) => text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '')
export const newest = records => [...records].sort((a, b) => b.time.localeCompare(a.time))

export function read(file, limit = RECORD_LIMIT) {
  const info = stat(file)
  check(info, 'File not found: ' + file)
  check(!info.isFile() || info.nlink === 1, path.basename(file) + ' has a hard link, so another path could change it. A backup or deduplication tool may have made it. Replace it with a real copy (cp -a, not cp -al).')
  check(info.isFile() && info.size <= limit, 'Unsafe or oversized file: ' + path.basename(file))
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
  try {
    // Flushed first, so a power cut cannot leave an empty file under the final name.
    fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600, flush: true })
    fs.renameSync(temp, target)
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
  keepName(path.dirname(target))
}
// The new name has to reach the disk too. Not every system allows it.
function keepName(dir) {
  let open
  try { fs.fsyncSync(open = fs.openSync(dir)) } catch {} finally { if (open !== undefined) fs.closeSync(open) }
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
// What an interrupted import still had to bring, or had just brought.
export function pendingNames(dir) {
  try {
    const names = JSON.parse(read(path.join(dir, IMPORTING), LIST_LIMIT))
    return new Set(Array.isArray(names) ? names : [])
  } catch { return new Set() }
}
export const nameOf = (kind, id) => (kind.dir ? kind.dir + '/' : '') + id + '.json'
// Writes records as one import. The notice lists what is still to come, so only
// the import that brings it can take the notice away.
export function putAll(dir, records, beforeWrite = () => {}) {
  const notice = path.join(dir, IMPORTING)
  let pending = []
  if (stat(notice)) {
    // An unreadable notice cannot say what is missing, so only the user can
    // decide that nothing is.
    try { pending = JSON.parse(read(notice, LIST_LIMIT)) } catch { pending = null }
    if (!Array.isArray(pending) || !pending.length || !pending.every(name => typeof name === 'string' && recordName.test(name))) pending = null
  }
  if (pending) {
    pending = [...new Set([...pending, ...records.map(({ kind, record }) => nameOf(kind, record.id))])]
    if (pending.length) writeAtomic(notice, JSON.stringify(pending))
  }
  // Only promise records in the home once a retry can see the durable list.
  beforeWrite()
  if (pending && !pending.length) return
  for (const { kind, record } of records) putRecord(dir, kind, record)
  remember(dir)
  check(pending, 'The records were saved, but the notice of an earlier interrupted import is damaged, so some may still be missing. Import the most recent copy you have. Then, to accept what is there, delete .mem-cortex/' + IMPORTING)
  check(pending.every(name => stat(path.join(dir, name))), interrupted)
  fs.rmSync(notice, { force: true })
}
// The names of all records ever seen here. Without it, deleting the file of a
// decision would silently bring back the one it had replaced.
const LIST = '.records'
export const LIST_LIMIT = 64 * 1024 * 1024
const recordName = new RegExp(`^(?:decisions/|tasks/)?${uuidText}\\.json$`)
const listed = dir => stat(path.join(dir, LIST)) ? read(path.join(dir, LIST), LIST_LIMIT).split('\n').filter(name => recordName.test(name)) : []
export function present(dir) {
  return ['', 'decisions/', 'tasks/'].flatMap(sub => {
    const from = path.join(dir, sub)
    return stat(from) ? fs.readdirSync(from).map(name => sub + name) : []
  }).filter(name => recordName.test(name))
}
export const hasRecords = dir => Boolean(dir && present(dir).length)
export const hasSessions = dir => Boolean(dir && stat(path.join(dir, 'sessions'))) && fs.readdirSync(path.join(dir, 'sessions')).some(name => name.endsWith('.json'))
export const hasContent = dir => hasRecords(dir) || hasSessions(dir)
function remember(dir) {
  const known = listed(dir)
  const all = [...new Set([...known, ...present(dir)])]
  if (all.length > known.length) writeAtomic(path.join(dir, LIST), all.join('\n') + '\n')
}
// seen adds names known from outside the folder, which survive its loss.
export function missingRecords(dir, seen = []) {
  const here = new Set(dir ? present(dir) : [])
  return [...new Set([...(dir ? listed(dir) : []), ...seen])].filter(name => !here.has(name))
}
// Starts the list again from what is here, once the user accepted a loss.
export const resetList = (dir, records = present(dir)) => writeAtomic(path.join(dir, LIST), records.map(name => name + '\n').join(''))
// Tells records from other files. A stray file or a sync tool's copy of a record
// that is here is ignored. A record that only exists under another name is not,
// because it may be the one that replaced a decision.
export function sortFiles(dir, kind) {
  const from = dir && (kind.dir ? folder(path.join(dir, kind.dir)) : dir)
  const names = (from ? fs.readdirSync(from).sort() : []).filter(name => name.endsWith('.json'))
  const ignored = names.filter(name => {
    if (recordName.test(name)) return false
    const id = new RegExp(uuidText).exec(name.toLowerCase())?.[0]
    return !id || names.includes(id + '.json')
  })
  return { from, names: names.filter(name => !ignored.includes(name)), ignored }
}
// repair names the IDs an import brings, whose damaged files here can be replaced.
export function readAll(dir, kind, { partial = false, repair, damaged = [] } = {}) {
  check(partial || !dir || !stat(path.join(dir, IMPORTING)), interrupted)
  const records = new Map()
  const { from, names } = sortFiles(dir, kind)
  for (const name of names) {
    try {
      const r = JSON.parse(read(path.join(from, name)))
      validate(kind, r)
      check(name === r.id + '.json', 'Record ID mismatch. If a sync tool renamed it, restore the name ID.json')
      records.set(r.id, r)
    } catch (error) {
      const file = path.join(from, name)
      if (repair?.has(name.slice(0, -5)) && stat(file)?.isFile() && stat(file).nlink === 1) {
        damaged.push(file)
        continue
      }
      const reason = error instanceof SyntaxError ? 'Not valid JSON. Import a backup that has this record to repair it. If no copy has it, move this file out of .mem-cortex and ask the user to run: mem-cortex trust' : error.message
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
      check(records.has(id), 'Record ' + id + ' is missing, but another one names it in ' + links + '. Restore it with import or sync. If this memory lost it for good, ask the user to run: mem-cortex trust')
      if (state.get(id) === 'open') {
        state.set(id, 'done')
        order.push(id)
        stack.pop()
        continue
      }
      state.set(id, 'open')
      for (const link of records.get(id)[links]) {
        used.add(link)
        check(state.get(link) !== 'open', 'Cycle in ' + links)
        if (state.get(link) !== 'done') stack.push(link)
      }
    }
  }
  return { used, order }
}
// before runs once the record is known to be valid, and can still refuse it.
export function writeRecord(dir, kind, record, before) {
  validate(kind, record)
  for (const key of kind.texts) {
    const secret = findSecret(record[key] ?? '')
    check(!secret, 'Refusing to save: ' + key + ' looks like it contains a credential (' + secret + '). Remove it and try again.' +
      (secret === 'password or key' ? ' For a policy reference, write the policy name without a password assignment, for example: password policy 2024.' : ''))
  }
  before?.()
  putRecord(dir, kind, record)
  try { remember(dir) } catch {} // The record is saved, and the next write completes the list.
}
export function serialize(record) {
  const json = JSON.stringify(record, null, 2) + '\n'
  check(Buffer.byteLength(json) <= RECORD_LIMIT, 'Record too large')
  return json
}
function putRecord(dir, kind, record) {
  const json = serialize(record)
  writeAtomic(path.join(kind.dir ? folder(path.join(dir, kind.dir), true) : dir, record.id + '.json'), json)
}
// A writer saves a record and then notes it in the home, so a reader may come in
// between. Looks a second time before reporting a difference.
export function settled(find) {
  const first = find()
  if (!first.length) return first
  pause(100)
  return find()
}
// Containers may share the name of the computer but not its process numbers.
const processSpace = () => {
  try { return process.platform === 'linux' ? fs.readlinkSync('/proc/self/ns/pid') : '' } catch { return '' }
}
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
// A directory is never a writer. Remove only empty directories, never their contents.
function lockInfo(file) {
  const info = stat(file)
  if (!info) return
  if (info.isDirectory() && !info.isSymbolicLink()) {
    try { fs.rmdirSync(file); return } catch (error) {
      if (error.code === 'ENOENT') return
    }
  } else if (info.isFile() && info.size <= 4096) return info
  throw new Error('Invalid lock ' + path.basename(file) + '. Stop writers, move it to a private backup and retry.')
}
// Whether the holder of a lock can be presumed gone.
function isStale(lock) {
  const held = lockInfo(lock)
  if (!held) return false
  const passed = Date.now() - held.mtimeMs
  const age = Math.abs(passed) // The clock may have been set back.
  if (age <= LOCK_STALE_MS) return false
  let pid, host, space
  try { [, pid, host, space] = fs.readFileSync(lock, 'utf8').split(' ') } catch (error) {
    return error.code !== 'ENOENT' && age >= LOCK_BUSY_MS // It may belong to another user.
  }
  if (!host || !(+pid > 0)) return true
  // A container or another computer. Nobody here can tell, so it gets the time.
  if (host !== os.hostname() || (space && space !== processSpace())) return age >= LOCK_BUSY_MS
  try { process.kill(+pid, 0) } catch (error) { if (error.code !== 'EPERM') return true }
  return passed >= LOCK_BUSY_MS
}
// Only one process at a time may remove a stale lock, and it looks again first.
// Otherwise a slow one could remove the new lock of whoever was faster.
function dropStale(lock) {
  const guard = lock + '.takeover'
  try { fs.writeFileSync(guard, '', { flag: 'wx', mode: 0o600 }) } catch {
    const left = lockInfo(guard) // By a process that crashed right here.
    if (left && Math.abs(Date.now() - left.mtimeMs) > LOCK_BUSY_MS) fs.rmSync(guard, { force: true })
    return
  }
  try { if (isStale(lock)) fs.rmSync(lock, { force: true }) } finally { fs.rmSync(guard, { force: true }) }
}
// Serializes writers on this machine between reading the state and writing.
export function withLock(dir, work) {
  const lock = path.join(dir, '.lock')
  const holder = [randomUUID(), process.pid, os.hostname(), processSpace()].join(' ').trim()
  const deadline = Date.now() + LOCK_WAIT_MS
  while (true) {
    try {
      const open = fs.openSync(lock, 'wx', 0o600)
      try { fs.writeFileSync(open, holder) } catch (error) { // Such as a full disk.
        fs.closeSync(open)
        fs.rmSync(lock, { force: true })
        throw error
      }
      fs.closeSync(open)
      break
    } catch (error) {
      if (error.code === 'EISDIR') { lockInfo(lock); continue }
      // Windows reports EPERM while another process is deleting the file.
      if (error.code !== 'EEXIST' && !(process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code))) throw error
    }
    if (isStale(lock)) dropStale(lock)
    check(Date.now() < deadline, 'Another writer is using this memory. Try again. If no other agent is running, a crashed one left ' + lock + ', which expires within 10 minutes.')
    pause(15)
  }
  try { return work() } finally {
    try { if (fs.readFileSync(lock, 'utf8') === holder) fs.rmSync(lock, { force: true }) } catch {}
  }
}
