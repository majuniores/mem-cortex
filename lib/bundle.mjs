// Moving a memory between devices: one file, encrypted unless told otherwise.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { linksMissing, readLinks } from './links.mjs'
import { DECISION, decisionsOf, HANDOFF, load } from './memory.mjs'
import { addIdentities, adoptId, checkMarker, damagedEntry, directory, identities, isTrusted, lostRecords, notedDigest, notNoted, projectId, scopeOf, witness } from './project.mjs'
import { redact, secretIn } from './secrets.mjs'
import { arrangeTasks, TASK } from './tasks.mjs'
import { check, digestOf, hasRecords, hasSessions, isId, isLost, lineage, nameOf, pendingNames, putAll, read, readAll, serialize, stat, validate, withLock, writeAtomic } from './store.mjs'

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

// Other devices would take false decisions for ones the user approved.
const reviewed = root => check(!hasRecords(directory(root)) || isTrusted(root), 'This memory was not created on this device, or is a copy of another, so its decisions may be false. Ask the user to review it and run mem-cortex trust before sharing it.')
const unreviewed = root => {
  const { unreviewed, strays } = load(root)
  return unreviewed.length + strays.length ? 'Some records were not recorded or imported on this device, so they may be false. Run mem-cortex doctor before sharing this memory.' : null
}
// An import may bring what is missing, so sync asks this only afterwards.
function incomplete(root) {
  const { missing, changed } = load(root)
  return missing.length ? 'Records are missing from this memory, and a copy of it would look complete. Run mem-cortex doctor.'
    : changed.length ? 'Records of this memory changed after they were saved. Run mem-cortex doctor.'
    : damagedEntry(root) ? 'This device can no longer tell whether records of this memory are missing. Run mem-cortex doctor.' : null
}
function pack(root, plain) {
  const secret = plain ? null : passphrase()
  check(plain || secret, 'Set MEM_CORTEX_PASSPHRASE to encrypt the file, or add --plain to write it unencrypted')
  reviewed(root)
  const trouble = unreviewed(root) ?? incomplete(root)
  check(!trouble, trouble)
  const dir = directory(root)
  const records = Object.fromEntries(Object.entries(KINDS).map(([name, kind]) => [name, [...readAll(dir, kind).values()]]))
  const text = JSON.stringify({ format, version: 1, project: projectId(root), also: identities(root).slice(1), scope: scopeOf(root), records })
  if (!secret) return bounded(text + '\n')
  const salt = randomBytes(16), iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret, salt), iv)
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return bounded(JSON.stringify({ format: format + '-encrypted', version: 1, salt: salt.toString('base64'), iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') }) + '\n')
}
// A file larger than a reader accepts would be a backup nobody can restore.
function bounded(text) {
  check(Buffer.byteLength(text) <= BUNDLE_LIMIT, 'This memory is too large for one file')
  return text
}
function unpack(file, encrypted) {
  let bundle
  try { bundle = JSON.parse(read(file, BUNDLE_LIMIT)) } catch (error) {
    throw error instanceof SyntaxError ? new Error('Not a mem-cortex bundle') : error
  }
  const sealed = bundle?.format === format + '-encrypted' && bundle.version === 1
  check(encrypted !== false || !sealed, 'The file in the shared folder is encrypted, and --plain would make it readable to anyone there. Set MEM_CORTEX_PASSPHRASE and leave --plain out, or delete the file first.')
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
const noChats = 'Imported conversations are not in this file. Keep the original conversations.json to import them again.'
export function exportTo(root, target, { plain }) {
  const file = path.resolve(target)
  check(!plain || outside(root, fs.realpathSync(path.dirname(file))), 'Choose a folder outside the project, so notes are not published with it')
  check(!stat(file), 'That file already exists. Choose another name.')
  const text = pack(root, plain)
  check(!stat(file), 'That file already exists. Choose another name.')
  writeAtomic(file, text) // Half a backup must not look like one.
  const notices = [
    ...(outside(root, fs.realpathSync(path.dirname(file))) ? [] : ['This file is inside the project, where it could be committed. Anyone who gets it can try passphrases without limit.']),
    ...(hasSessions(directory(root)) ? [noChats] : [])]
  return { exported: file, encrypted: !plain, ...(notices.length ? { notice: notices.join(' ') } : {}) }
}
// learn decides which of the identities a file claims may be believed.
export function importFrom(root, source, { anyProject, encrypted, learn = ids => ids, meeting, allowCredentials = meeting } = {}) {
  const bundle = unpack(path.resolve(source), encrypted)
  const theirs = learn(idsOf(bundle))
  const from = bundle.scope ?? null
  check(from === scopeOf(root), 'This file holds ' + (from ? 'the shared memory ' + from + '. Import it with --scope ' + from : 'a project, not a shared memory'))
  return withLock(directory(root, true), () => {
    const dir = directory(root)
    // Reads the kinds one by one, because an interrupted import stops load.
    checkMarker(root)
    const damaged = []
    const plan = Object.entries(KINDS).map(([name, kind]) => {
      const merged = readAll(dir, kind, { partial: true, damaged, repair: new Set((bundle.records[name] ?? []).map(record => record?.id)) })
      const known = new Set(merged.keys())
      for (const record of bundle.records[name] ?? []) {
        validate(kind, record)
        const local = merged.get(record.id)
        if (local && !isDeepStrictEqual(local, record)) {
          // The stand-in for a lost record gives way to the real one.
          if (isLost(record)) continue
          const name = nameOf(kind, record.id)
          const noted = notedDigest(root, name)
          const spoiled = noted === digestOf(record)
          if (isLost(local) || spoiled) {
            if (spoiled) damaged.push(path.join(dir, name))
            merged.delete(record.id)
            known.delete(record.id)
          }
        }
        check(!merged.has(record.id) || isDeepStrictEqual(merged.get(record.id), record),
          'Refusing to import: a record differs from the local one with the same ID: ' + record.id)
        serialize(record)
        merged.set(record.id, record)
      }
      // Linked records come first, so an interrupted import never leaves a gap.
      const { order } = lineage(merged, kind.links)
      if (kind === TASK) arrangeTasks(merged)
      return { name, kind, known, merged, fresh: order.filter(id => !known.has(id)).map(id => merged.get(id)) }
    })
    const mine = identities(root)
    // One identity can be shared by projects made from the same template.
    const arrives = plan.flatMap(({ name, kind }) => (bundle.records[name] ?? []).map(record => nameOf(kind, record.id)))
    const here = plan.flatMap(({ kind, known }) => [...known].map(id => nameOf(kind, id)))
    const familiar = new Set([...here, ...lostRecords(root), ...damaged.map(file => path.relative(dir, file).split(path.sep).join('/'))])
    if (arrives.length && !arrives.some(name => familiar.has(name)) && theirs.some(id => mine.includes(id))) {
      check(!meeting, 'This file has the identity of this project but no record in common with it. If it is this project on another device, run once: mem-cortex import "' + path.resolve(source) + '"' + (here.length ? ' --any-project' : '') + '. If this folder was made from a copy or template of another project, run: mem-cortex init --new-identity')
      check(anyProject || !here.length, 'This file has the identity of this project but no record in common with it, as happens between projects made from the same template. If you are sure they are the same, add --any-project. Otherwise run: mem-cortex init --new-identity')
    }
    const arriving = plan.flatMap(({ kind, fresh }) => fresh.map(record => ({ kind, record })))
    const credentials = arriving.filter(({ record }) => secretIn(record)).map(({ record }) => record.id)
    check(allowCredentials || !credentials.length, 'Refusing to import: these records look like they contain a credential, which every agent here could read: ' + credentials.slice(0, 5).join(', ') + '. Revoke it at its provider. Then, to import them anyway, add --allow-credentials.')
    const before = projectId(root)
    // Records an interrupted import had brought were never reported, so they count
    // as new now.
    const pending = pendingNames(dir)
    const choices = plan.find(p => p.kind === DECISION)
    const reported = new Set([...choices.known].filter(id => !pending.has(nameOf(DECISION, id))))
    const replaced = replacedBy({ known: reported, merged: choices.merged })
    if (!theirs.some(id => mine.includes(id))) {
      const fresh = plan.every(p => !p.known.size) && !hasSessions(dir) && !readLinks(root).length && !linksMissing(root) && mine.length < 2
      check(anyProject || (theirs.length && fresh),
        'This file comes from a different project, and this memory already holds records, conversations or links. If you are sure they are the same, add --any-project.')
      if (theirs.length && (fresh || !mine.length)) adoptId(root, theirs[0])
    }
    addIdentities(root, theirs)
    const adopted = projectId(root) !== before
    let noted
    putAll(dir, arriving, () => {
      noted = witness(root, arriving.map(({ kind, record }) => [nameOf(kind, record.id), record]))
      for (const file of damaged) setAside(file)
    })
    const applies = new Set(decisionsOf(choices.merged).filter(d => d.state === 'in_force').map(d => d.record.id))
    const news = [...choices.merged.values()].filter(r => applies.has(r.id) && !reported.has(r.id)).map(({ id, topic, decision, source }) => ({ id, topic: redact(topic), decision: redact(decision), source: redact(source) }))
    const joined = identities(root).filter(id => mine.length && !mine.includes(id) && id !== projectId(root))
    const warnings = [
      ...(credentials.length ? ['Some records look like they contain a credential. Revoke it at its provider. Every agent here can read them.'] : []),
      ...(noted ? [] : [notNoted])]
    return { added: Object.fromEntries(plan.map(p => [p.name, p.fresh.length])), status: load(root).state.status,
      ...(pending.size ? { resumed: 'This finished an import that was interrupted. new_decisions and replaced cover both parts.' } : {}),
      ...(adopted ? { adopted: projectId(root), notice: 'This project had no records, so it took the identity of the file, and CORTEX.md changed. If this is the wrong file, undo that change and delete .mem-cortex.' } : {}),
      ...(news.length ? { new_decisions: news } : {}), ...(damaged.length ? { repaired: damaged.map(file => path.basename(file)) } : {}),
      ...(replaced.length ? { replaced } : {}), ...(joined.length ? { joined } : {}),
      ...(credentials.length ? { credentials } : {}), ...(warnings.length ? { warning: warnings.join(' ') } : {}) }
  })
}
// Every damaged version is kept, because an earlier one may hold what is wanted.
function setAside(file) {
  for (let i = 1; ; i++) {
    const kept = file.replace(/json$/, (i > 1 ? i + '.' : '') + 'damaged')
    if (!stat(kept)) return fs.renameSync(file, kept)
  }
}
const idsOf = bundle => [bundle.project, ...bundle.also].filter(Boolean)
// Decisions in force here that stop applying with the records that arrive.
function replacedBy({ known, merged }) {
  const now = decisionsOf(merged)
  // Works from the records alone, because one that is missing here may be arriving.
  const local = [...known].map(id => merged.get(id))
  const retired = new Set(local.flatMap(r => r.supersedes))
  const after = new Set(now.filter(d => d.state === 'in_force').map(d => d.record.id))
  return local.filter(r => r.status === 'approved' && !retired.has(r.id) && !after.has(r.id))
    .map(({ id, topic, decision }) => ({ id, topic: redact(topic), decision: redact(decision), by: now.filter(d => d.record.supersedes.includes(id)).map(d => d.record.id) }))
}
// Merges with whatever the shared folder holds, then stores the union there.
export function sync(root, target, { plain }) {
  const id = projectId(root)
  check(id, 'This project has no identity yet. Run mem-cortex init --refresh first.')
  reviewed(root)
  // Refused before anything changes here. A memory that cannot be read now, such as
  // after an interrupted import, may be what this sync repairs.
  let doubt = null
  try { doubt = unreviewed(root) } catch {}
  check(!doubt, doubt)
  const shared = fs.realpathSync(path.resolve(target))
  check(outside(root, shared), 'Choose a folder outside the project, so notes are not published with it')
  const fileOf = name => path.join(shared, name + '.cortex')
  // Two devices writing at once must not drop each other's work. An import can
  // teach this memory another identity, whose file is then read as well.
  let kept = null, nothing = false
  const results = withLock(shared, () => {
    const done = new Map()
    let next
    while ((next = identities(root).find(name => !done.has(name)))) {
      const learn = ids => believed(ids, next, identities(root), name => stat(fileOf(name)) ? idsOf(unpack(fileOf(name), !plain)) : null)
      done.set(next, stat(fileOf(next)) ? importFrom(root, fileOf(next), { encrypted: !plain, learn, meeting: true }) : null)
    }
    // Also under the names of joined memories, whose devices may not know yet.
    kept = incomplete(root)
    // An empty file would let any project with the same identity claim it.
    nothing = !hasRecords(directory(root)) && !stat(fileOf(id))
    const text = kept || nothing ? null : pack(root, plain)
    const read = [...done.values()].filter(Boolean)
    try { if (text) for (const name of done.keys()) writeAtomic(fileOf(name), text) } catch (error) {
      if (!read.length) throw error
      kept = error.message // What changed here still has to be told.
    }
    return read
  })
  const received = results.length ? Object.fromEntries(Object.keys(KINDS).map(kind => [kind, results.reduce((sum, r) => sum + r.added[kind], 0)])) : null
  const lists = Object.fromEntries(['new_decisions', 'replaced', 'repaired', 'joined', 'credentials'].map(key => [key, results.flatMap(r => r[key] ?? [])]).filter(([, list]) => list.length))
  const mine = identities(root).map(name => name + '.cortex')
  const others = fs.readdirSync(shared).filter(name => name.endsWith('.cortex') && !mine.includes(name))
  // Cloud folders rename one of two versions written at the same moment.
  const copies = others.filter(name => identities(root).some(one => name.includes(one)))
  const notices = [
    ...(copies.length ? ['These files look like conflicting copies of this memory made by a cloud folder. Import each one, sync again, then delete them: ' + copies.join(', ')] : []),
    ...(others.length > copies.length && !received ? ['This folder also holds other memories. If one of them is this project on another device, import it here first with --any-project: ' + others.filter(name => !copies.includes(name)).join(', ')] : [])]
  return { synced: kept || nothing ? null : fileOf(id), ...(nothing ? { warning: 'This memory has no records yet, so nothing was written to the folder.' } : {}), ...(kept ? { warning: 'What the folder had is here now, but this memory was not written to it. ' + kept } : {}), encrypted: !plain, received, status: load(root).state.status, ...lists,
    ...(notices.length ? { notice: notices.join(' ') } : {}) }
}
// A file may say that other memories belong to this one. That is believed only
// if the file of the other memory says so too. Otherwise, one altered line would
// pull another client's memory in.
function believed(ids, name, mine, read) {
  check(ids.includes(name), name + '.cortex holds another memory and does not name this one. Someone may have renamed or changed it.')
  const known = new Set(mine)
  const claims = new Map(ids.filter(id => !known.has(id)).map(id => [id, read(id)]).filter(([, theirs]) => theirs))
  let more = true
  while (more) {
    more = false
    for (const [id, theirs] of claims) if (theirs.some(other => known.has(other))) {
      known.add(id)
      claims.delete(id)
      more = true
    }
  }
  const [stranger] = claims.keys()
  check(!stranger, stranger + '.cortex is another memory that does not name this project, although ' + name + '.cortex says they are one. Someone may have changed it. If they really are one memory, run mem-cortex import on that file with --any-project.')
  return ids.filter(id => known.has(id))
}
