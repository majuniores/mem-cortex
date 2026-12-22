// Accepting a memory as it is, once the user reviewed it.
import fs from 'node:fs'
import path from 'node:path'
import { DECISION, HANDOFF, load } from './memory.mjs'
import { changedIn, directory, known, lostRecords, homeDir, projectId, trustLocked, trustOnlyLocked } from './project.mjs'
import { redact } from './secrets.mjs'
import { LOST, check, digestOf, nameOf, read, readAll, splitList, stat, withLock, writeAtomic, writeRecord } from './store.mjs'
import { TASK } from './tasks.mjs'

// When a record in the middle of a history is gone for good, a stand-in with its
// ID closes the gap. It repeats nothing it cannot know, so what the lost record
// had replaced shows up again as a conflict for the user to settle. It is always
// the same, so two devices that write it do not contradict each other.
const standIn = {
  handoffs: (id, { time }) => ({ version: 1, id, parents: [], time, ...LOST, goal: LOST.source, done: LOST.source, next: LOST.source, source: undefined }),
  decisions: (id, { time, topic }) => ({ version: 1, id, supersedes: [], time, status: 'approved', ...LOST, topic: redact(topic), decision: LOST.source }),
  tasks: (id, { time, task }) => ({ version: 1, id, task: task ?? id, supersedes: !task || task === id ? [] : [task], depends: [], time, status: 'open', ...LOST, title: LOST.source, source: undefined })
}
function gaps(kind, records) {
  const found = new Map()
  const need = (id, child) => { if (!records.has(id) && !found.has(id)) found.set(id, child) }
  for (const r of [...records.values()].sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id))) {
    if (kind === TASK) {
      need(r.task, { time: r.time })
      for (const id of r.depends) need(id, { time: r.time })
    }
    for (const id of r[kind.links]) need(id, r)
  }
  return found
}
const kinds = { handoffs: HANDOFF, decisions: DECISION, tasks: TASK }
// What the user is about to accept, or just accepted, with enough to judge it.
// Reads the records one by one, because a gap in a history stops load. Where this
// device noted nothing, all of it is new.
function review(root) {
  const dir = directory(root)
  const all = Object.entries(kinds).flatMap(([type, kind]) => {
    const records = readAll(dir, kind)
    return [...records.values()].map(record => ({ kind, record, name: nameOf(kind, record.id) }))
      .concat([...gaps(kind, records)].map(([id, child]) => ({
        kind, name: nameOf(kind, id), gap: true, record: JSON.parse(JSON.stringify(standIn[type](id, child)))
      })))
  })
  const lost = all.filter(r => r.gap).map(r => r.name)
  const present = all.filter(r => !r.gap)
  const noted = known(root).records ?? new Set()
  const differs = changedIn(root)
  const choices = present.filter(r => r.kind === DECISION)
  const retired = new Set(choices.flatMap(r => r.record.supersedes))
  const stateOf = r => retired.has(r.id) ? 'superseded' : r.status === 'approved' ? 'in_force' : r.status
  const about = r => ({ id: r.id, state: stateOf(r), topic: redact(r.topic), decision: redact(r.decision), source: redact(r.source) })
  const brief = ({ kind, name, record: r }) => ({ record: name, agent: r.agent, text: redact(kind === HANDOFF ? r.done : kind === TASK ? r.title : r.topic + ': ' + r.decision) })
  const fresh = present.filter(r => !noted.has(r.name))
  const unreviewed = fresh.filter(r => r.kind === DECISION && ['in_force', 'revoked'].includes(stateOf(r.record))).map(r => about(r.record))
  const loaded = lost.length ? null : load(root)
  const pending = new Set(unreviewed.map(r => r.id))
  const byId = new Map(choices.map(r => [r.record.id, r.record]))
  const conflicts = !loaded ? [] : loaded.state.decisions.conflicts.flat().filter(id => !pending.has(id))
    .map(id => about(byId.get(id)))
  const lists = { lost_for_good: lost, missing: lostRecords(root).filter(name => !lost.includes(name)),
    changed: present.filter(r => differs(r.kind, r.record)).map(brief), unreviewed,
    stray_records: fresh.filter(r => r.kind !== DECISION || r.record.status === 'proposed').map(brief), conflicts }
  const details = Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length))
  if (loaded?.warnings.topic_migration) details.topic_migration = loaded.warnings.topic_migration
  const digests = Object.fromEntries(all.map(r => [r.name, digestOf(r.record)]))
  const revision = digestOf([root, projectId(root), digests, details])
  return { all, details, digests, revision }
}

// A preview records only a fingerprint outside the project. An explicit revision
// also protects a reviewer when another session has since taken a new preview.
export function accept(root, ids, { preview, confirm }) {
  check(!preview || (!ids && confirm === undefined), 'Use trust --preview by itself')
  const file = path.join(homeDir(), 'previews', digestOf(root))
  const dir = directory(root, !preview)
  const apply = () => {
    const { all, details, digests, revision } = review(root)
    if (preview) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      writeAtomic(file, revision)
      return { preview: root, revision, would_accept: details }
    }
    const expected = confirm ?? (stat(file) ? read(file) : undefined)
    check(expected === undefined || expected === revision, 'Memory changed since review. Run mem-cortex trust --preview again.')
    if (ids) {
      const records = all.filter(r => !r.gap).map(r => [r.name, r.record])
      const accepted = trustOnlyLocked(root, splitList(ids), records)
      fs.rmSync(file, { force: true })
      return { trusted: root, accepted }
    }
    for (const r of all) if (r.gap) writeRecord(dir, r.kind, r.record)
    trustLocked(root, digests)
    fs.rmSync(file, { force: true })
    const { state } = load(root)
    return { trusted: root, status: state.status, ...(Object.keys(details).length ? { accepted: details } : {}),
      ...(state.conflict_in.length ? { still_in_conflict: state.conflict_in } : {}),
      in_force: state.decisions.in_force.map(({ id, topic, decision, source }) => ({ id, topic, decision, source })) }
  }
  return dir ? withLock(dir, apply) : apply()
}
