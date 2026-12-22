// Accepting a memory as it is, once the user reviewed it.
import { DECISION, HANDOFF, load } from './memory.mjs'
import { changedIn, directory, known, lostRecords, trust, trustOnly } from './project.mjs'
import { redact } from './secrets.mjs'
import { LOST, nameOf, readAll, splitList, withLock, writeRecord } from './store.mjs'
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
function closeGaps(root) {
  const dir = directory(root, true)
  return withLock(dir, () => Object.entries(kinds)
    .flatMap(([name, kind]) => [...gaps(kind, readAll(dir, kind))].map(([id, child]) => {
      writeRecord(dir, kind, JSON.parse(JSON.stringify(standIn[name](id, child))))
      return nameOf(kind, id)
    })))
}
// What the user is about to accept, or just accepted, with enough to judge it.
// Reads the records one by one, because a gap in a history stops load. Where this
// device noted nothing, all of it is new.
function review(root, replaced = []) {
  const dir = directory(root)
  const all = Object.entries(kinds).flatMap(([, kind]) => {
    const records = readAll(dir, kind)
    return [...records.values()].map(record => ({ kind, record, name: nameOf(kind, record.id) }))
      .concat([...gaps(kind, records).keys()].map(id => ({ kind, name: nameOf(kind, id), gap: true })))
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
  const conflicts = lost.length ? [] : load(root).state.decisions.conflicts.flat().filter(id => !unreviewed.some(d => d.id === id))
    .map(id => about(choices.find(r => r.record.id === id).record))
  const lists = { lost_for_good: lost, missing: lostRecords(root).filter(name => !lost.includes(name)),
    changed: present.filter(r => differs(r.kind, r.record) && !replaced.includes(r.name)).map(brief), unreviewed,
    stray_records: fresh.filter(r => r.kind !== DECISION || r.record.status === 'proposed').map(brief), conflicts }
  return Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length))
}
function everything(root) {
  const { records, ledger, work } = load(root)
  return [...[...records.values()].map(r => [HANDOFF, r]), ...ledger.map(d => [DECISION, d.record]), ...[...work.records.values()].map(r => [TASK, r])]
    .map(([kind, r]) => [nameOf(kind, r.id), r])
}
export function accept(root, ids, preview) {
  if (preview) return { preview: root, would_accept: review(root) }
  if (ids) return { trusted: root, accepted: trustOnly(root, splitList(ids), everything(root)) }
  const replaced = closeGaps(root)
  const accepted = { ...(replaced.length ? { lost_for_good: replaced } : {}), ...review(root, replaced) }
  trust(root)
  const { state } = load(root)
  return { trusted: root, status: state.status, ...(Object.keys(accepted).length ? { accepted } : {}),
    ...(state.conflict_in.length ? { still_in_conflict: state.conflict_in } : {}),
    in_force: state.decisions.in_force.map(({ id, topic, decision, source }) => ({ id, topic, decision, source })) }
}
