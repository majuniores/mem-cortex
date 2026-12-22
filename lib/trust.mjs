// Accepting a memory as it is, once the user reviewed it.
import { DECISION, HANDOFF, load } from './memory.mjs'
import { directory, trust, trustOnly } from './project.mjs'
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
function closeGaps(root) {
  const dir = directory(root, true)
  return withLock(dir, () => Object.entries({ handoffs: HANDOFF, decisions: DECISION, tasks: TASK })
    .flatMap(([name, kind]) => [...gaps(kind, readAll(dir, kind))].map(([id, child]) => {
      writeRecord(dir, kind, JSON.parse(JSON.stringify(standIn[name](id, child))))
      return nameOf(kind, id)
    })))
}
// What the user is about to accept, or just accepted, with enough to judge it.
function review(root, replaced = []) {
  const { ledger, missing, changed, unreviewed, strays, state } = load(root)
  const about = id => {
    const found = ledger.find(d => d.record.id === id)
    return { id, state: found.state, topic: redact(found.record.topic), decision: redact(found.record.decision), source: redact(found.record.source) }
  }
  const lists = { missing, changed: changed.filter(name => !replaced.includes(name)), unreviewed: unreviewed.map(about), stray_records: strays, conflicts: state.decisions.conflicts.flat().filter(id => !unreviewed.includes(id)).map(about) }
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
