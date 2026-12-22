// Handoffs and decisions: the current state, how it changes, and how to query it.
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { loadSessions, searchSessions } from './chats.mjs'
import { linksMissing, readLinks } from './links.mjs'
import { checkMarker, directory, isTrusted, openScope, projectId, scopeExists, scopeOf, unknownOrigin } from './project.mjs'
import { redact } from './secrets.mjs'
import { activeTasks, loadTasks, TASK } from './tasks.mjs'
import { check, cleanId, clip, fold, hasRecords, lineage, missingRecords, newest, onlyFields, readAll, splitList, topicKey, withLock, writeRecord } from './store.mjs'

export const HANDOFF = { links: 'parents', required: 4,
  texts: ['agent', 'goal', 'done', 'next', 'decisions', 'evidence', 'blockers', 'artifacts'] }
export const DECISION = { dir: 'decisions', links: 'supersedes', extra: ['status'], required: 4,
  texts: ['agent', 'topic', 'decision', 'source', 'reason'],
  check(r) {
    check(['proposed', 'approved', 'revoked'].includes(r.status), 'Use status proposed, approved or revoked')
    check(r.status !== 'proposed' || !r.supersedes.length, 'A proposal cannot supersede. Approve it to replace a decision.')
    check(r.status !== 'revoked' || r.supersedes.length, 'Name the revoked decision in supersedes')
  } }

export function load(root) {
  checkMarker(root)
  const dir = directory(root)
  const records = readAll(dir, HANDOFF)
  const { used } = lineage(records, 'parents')
  const tips = [...records.values()].filter(r => !used.has(r.id))
  const own = decisionsOf(readAll(dir, DECISION))
  const decisions = summary(own)
  const disputed = disputesIn(own, decisions.conflicts)
  const ledger = own.map(d => mark(disputed, d))
  const inherited = inherit(root, decisions.in_force, disputed)
  const work = loadTasks(dir)
  const tasks = activeTasks(work.tasks)
  const missing = missingRecords(dir)
  const conflictIn = [...(missing.length ? ['missing_records'] : []), ...(tips.length > 1 ? ['handoffs'] : []), ...(decisions.conflicts.length ? ['decisions'] : []),
    ...(inherited.some(s => s.conflicts?.length) ? ['inherited'] : []),
    ...(tasks.some(task => task.status === 'conflict') ? ['tasks'] : [])]
  const inForce = rulesOf({ decisions, inherited })
  const warnings = {
    ...(missing.length ? { missing_records: `${missing.length} records are missing from .mem-cortex, so something older may look current: ${missing.slice(0, 5).join(', ')}. Restore them with import or sync. To accept the loss, delete .mem-cortex/.records` } : {}),
    ...(linksMissing(root) ? { missing_links: 'This project had links to shared memories that this device cannot find, so inherited decisions are missing. Check MEM_CORTEX_HOME, or link again.' } : {}),
    ...(hasRecords(dir) && !isTrusted(root) ? { unknown_origin: unknownOrigin } : {})
  }
  const warning = Object.values(warnings).join(' ')
  return { records, ledger, work, disputed, warnings, state: {
    project: { name: scopeOf(root) ?? path.basename(root), id: projectId(root) },
    status: conflictIn.length ? 'conflict' : tips.length || inForce.length || tasks.length ? 'ready' : 'empty',
    conflict_in: conflictIn, base: baseOf(tips, inForce), ...(warning ? { warning } : {}), tips, decisions, inherited, tasks } }
}
const rulesOf = state => [...state.decisions.in_force, ...state.inherited.flatMap(s => s.in_force)]
// Decisions in force from linked scopes, closest first. A topic settled closer
// to the project hides the same topic further away.
function inherit(root, own, disputed) {
  const settled = new Set(own.map(r => topicKey(r.topic)))
  return readLinks(root).map(({ scope, topics }) => {
    if (!scopeExists(scope)) return { scope, missing: true, in_force: [] }
    let shared, missing
    try {
      const dir = directory(openScope(scope))
      const theirs = decisionsOf(readAll(dir, DECISION))
      missing = missingRecords(dir)
      shared = summary(theirs)
      for (const [id, others] of disputesIn(theirs, shared.conflicts)) disputed.set(id, others)
    } catch (error) {
      throw new Error('In linked scope ' + scope + ': ' + error.message)
    }
    const allowed = topics && new Set(topics.map(topicKey))
    const visible = shared.in_force.filter(r => !allowed || allowed.has(topicKey(r.topic)))
    const inForce = visible.filter(r => !settled.has(topicKey(r.topic)))
    const ids = new Set(inForce.map(r => r.id))
    const result = { scope, in_force: inForce,
      overridden: visible.filter(r => !ids.has(r.id)).map(r => r.topic),
      conflicts: shared.conflicts.filter(group => group.every(id => ids.has(id))),
      ...(missing.length ? { warning: missing.length + ' records are missing from this shared memory, so an older decision may look current. Run doctor with --scope ' + scope } : {}) }
    for (const r of visible) settled.add(topicKey(r.topic))
    return result
  })
}
// The base names everything a writer must have seen: the tips and, when there
// are any, a digest of the decisions in force.
function baseOf(tips, inForce) {
  const head = tips.map(r => r.id).join(',') || 'empty'
  if (!inForce.length) return head
  return head + '~' + createHash('sha256').update(inForce.map(r => r.id).sort().join(',')).digest('hex').slice(0, 16)
}
export function decisionsOf(records) {
  const { used } = lineage(records, 'supersedes')
  return newest(records.values()).map(record => ({
    state: used.has(record.id) ? 'superseded' : record.status === 'approved' ? 'in_force' : record.status, record }))
}
// Two devices can revoke and replace the same decision without knowing of each
// other. Finds decisions in force that descend from one retired by a revocation
// nobody has answered yet.
function contested(ledger) {
  const byId = new Map(ledger.map(d => [d.record.id, d.record]))
  const revokedBy = new Map()
  for (const { state, record } of ledger) {
    if (state === 'revoked') for (const id of record.supersedes) revokedBy.set(id, [...(revokedBy.get(id) ?? []), record.id])
  }
  const found = new Map()
  for (const { state, record } of revokedBy.size ? ledger : []) {
    if (state !== 'in_force') continue
    const seen = new Set(record.supersedes)
    for (const id of seen) for (const older of byId.get(id).supersedes) seen.add(older)
    const revocations = [...new Set([...seen].flatMap(id => revokedBy.get(id) ?? []))]
    if (revocations.length) found.set(record.id, revocations)
  }
  return found
}
// Writers refuse to replace a decision about another topic. One that did so came
// from elsewhere, and the user has not confirmed it here.
function crossing(ledger) {
  const byId = new Map(ledger.map(d => [d.record.id, d.record]))
  return new Map(ledger.filter(d => d.state === 'in_force').map(({ record }) => [record.id, record.supersedes
    .filter(id => byId.get(id).status === 'approved' && topicKey(byId.get(id).topic) !== topicKey(record.topic))]).filter(([, ids]) => ids.length))
}
// Which records each contested decision disagrees with.
function disputesIn(ledger, conflicts) {
  const [revoked, crossed] = [contested(ledger), crossing(ledger)]
  return new Map(conflicts.flatMap(group => group.map(id =>
    [id, [...group.filter(other => other !== id), ...(revoked.get(id) ?? []), ...(crossed.get(id) ?? [])]])))
}
export const mark = (disputed, d) => disputed.has(d.record.id) ? { ...d, contested: true, conflict_with: disputed.get(d.record.id) } : d
function summary(ledger) {
  const pick = state => ledger.filter(d => d.state === state).map(d => d.record)
  const inForce = pick('in_force')
  const topics = Map.groupBy(inForce, r => topicKey(r.topic))
  const conflicts = [...topics.values()].filter(group => group.length > 1).map(group => group.map(r => r.id))
  for (const id of [...contested(ledger).keys(), ...crossing(ledger).keys()]) if (!conflicts.flat().includes(id)) conflicts.push([id])
  const revoked = pick('revoked').slice(0, 10).map(({ id, topic, decision, source, time }) => ({ id, topic, decision, source, time }))
  return { in_force: inForce, proposed: pick('proposed'), conflicts, revoked }
}
export function save(root, { base: given, ...data }) {
  onlyFields(data, HANDOFF.texts)
  return withLock(directory(root, true), () => {
    const { state } = load(root)
    if (given !== state.base) {
      check(typeof given !== 'string' || given.includes('~') || !state.base.startsWith(given + '~'),
        'This base does not cover the decisions in force. Either it did not come from resume, or the decisions in force changed since. Run resume, check your work against them, then hand off with the base it shows.')
      check(typeof given !== 'string' || given.split('~')[0] !== state.base.split('~')[0],
        'The decisions in force changed since this base was read. Resume, check your work against them, then hand off with the new base.')
      check(false, 'Missing or stale base. Resume and reconcile before saving.')
    }
    const record = { version: 1, id: randomUUID(), parents: state.tips.map(r => r.id), time: new Date().toISOString(), ...data }
    writeRecord(directory(root), HANDOFF, record)
    const after = load(root).state
    // A shared memory has its own writers. The base returned covers only what
    // this agent read, so its next handoff waits for a new resume.
    const base = baseOf(after.tips, rulesOf(state))
    const warnings = [
      ...(base !== after.base ? ['Saved, but a shared decision in force changed while saving. Resume and check your work against it.'] : []),
      ...(after.conflict_in.length ? ['Saved, but there are unresolved conflicts in: ' + after.conflict_in.join(', ') + '. Ask the user to settle them.'] : [])]
    return { saved: record.id, status: after.status, base, ...(warnings.length ? { warning: warnings.join(' ') } : {}) }
  })
}
export function decide(root, { supersedes, status = 'proposed', ...data }) {
  onlyFields(data, DECISION.texts)
  return withLock(directory(root, true), () => {
    const { ledger, state } = load(root)
    const targets = splitList(supersedes).map(cleanId)
    const record = { version: 1, id: randomUUID(), supersedes: targets, time: new Date().toISOString(), status, ...data }
    DECISION.check(record)
    check(typeof data.topic === 'string', 'Missing or invalid topic')
    for (const id of targets) {
      const target = ledger.find(d => d.record.id === id)
      check(target && ['in_force', 'proposed'].includes(target.state), 'Unknown or already retired decision: ' + id)
      check(topicKey(target.record.topic) === topicKey(data.topic),
        'A decision can only supersede one on the same topic. That one is about: ' + target.record.topic)
    }
    const rivals = status === 'approved' ? state.decisions.in_force
      .filter(r => topicKey(r.topic) === topicKey(data.topic) && !targets.includes(r.id)).map(r => r.id) : []
    check(!rivals.length, 'This topic already has a decision in force. Confirm the change, then add it to supersedes: ' + rivals.join(','))
    // Confirming a contested decision also answers the revocation.
    const disputes = contested(ledger)
    if (status === 'approved') record.supersedes.push(...new Set(targets.flatMap(id => disputes.get(id) ?? [])))
    writeRecord(directory(root), DECISION, record)
    return { saved: record.id, state: load(root).ledger.find(d => d.record.id === record.id).state }
  })
}
export function approve(root, id, { agent, source, replaces }) {
  const { state, record } = find(root, id)
  // Approving a contested decision again keeps it.
  const kept = load(root).state.decisions.conflicts.flat().includes(record.id)
  check(state === 'proposed' || kept, 'That decision is not a proposal waiting for approval. Its state is ' + state + '.')
  const { topic, decision, reason } = record
  return decide(root, { agent, topic, decision, source, ...(reason ? { reason } : {}), status: 'approved', supersedes: [id, ...splitList(replaces)].join(',') })
}
export function revoke(root, id, { agent, source, reason }) {
  const { topic, decision } = find(root, id).record
  return decide(root, { agent, topic, decision: clip('Revoked: ' + redact(decision), 4000), source, ...(reason ? { reason } : {}), status: 'revoked', supersedes: id })
}
function find(root, id) {
  const found = load(root).ledger.find(d => d.record.id === cleanId(id))
  check(found, 'Unknown decision: ' + id)
  return found
}
export function decisions(root) {
  const { ledger, state } = load(root)
  return { decisions: ledger, ...state.decisions, inherited: state.inherited }
}
export function search(root, query) {
  check(typeof query === 'string' && query.trim(), 'Provide a search term')
  const { records, ledger, work, state, disputed } = load(root)
  const terms = fold(query).trim().split(/\s+/)
  const matches = (r, keys) => {
    const text = fold(keys.map(k => r[k] ?? '').join('\n'))
    return terms.every(term => text.includes(term))
  }
  const hits = newest(records.values()).filter(r => matches(r, HANDOFF.texts))
  const shared = state.inherited.flatMap(s => s.in_force.map(record => mark(disputed, { state: 'in_force', scope: s.scope, record })))
  const rank = d => ['in_force', 'proposed'].indexOf(d.state) + 1 || 3
  const choices = [...ledger, ...shared].filter(d => matches(d.record, DECISION.texts)).sort((a, b) => rank(a) - rank(b))
  const missing = state.inherited.filter(s => s.missing).map(s => s.scope)
  const found = new Set([...work.records.values()].filter(r => matches(r, TASK.texts)).map(r => r.task))
  const tasks = work.tasks.filter(task => found.has(task.id))
  const sessions = searchSessions(loadSessions(directory(root)), query)
  return { total: hits.length + choices.length + tasks.length + sessions.length,
    handoffs_total: hits.length, decisions_total: choices.length, tasks_total: tasks.length, sessions_total: sessions.length,
    hits: hits.slice(0, 10).map(record => ({ current: state.tips.includes(record), record })),
    decisions: choices.slice(0, 10), tasks: tasks.slice(0, 10), sessions: sessions.slice(0, 10),
    ...(missing.length ? { missing_scopes: missing } : {}) }
}
// Accepts 7d, 36h or a UTC calendar date.
function startOf(since) {
  const [, amount, unit] = /^(\d{1,5})([dh])$/.exec(since) ?? []
  if (amount) return new Date(Date.now() - amount * (unit === 'd' ? 86400000 : 3600000)).toISOString()
  const day = /^\d{4}-\d\d-\d\d$/.test(since) ? new Date(since) : new Date(NaN)
  check(!isNaN(day) && day.toISOString().startsWith(since), 'Use since as 7d, 36h or YYYY-MM-DD')
  return day.toISOString()
}
export function activity(root, { since = '7d', agent = '', ...rest }) {
  check(!Object.keys(rest).length, 'Unknown field: ' + Object.keys(rest)[0] + '. Use: since, agent')
  const { records, ledger, work } = load(root)
  const from = startOf(since)
  const entries = [...[...records.values()].map(record => ({ type: 'handoff', record })),
    ...ledger.map(d => ({ type: 'decision', ...d })),
    ...[...work.records.values()].map(record => ({ type: 'task', record }))]
    .filter(({ record }) => record.time >= from && fold(record.agent).includes(fold(agent)))
    .sort((a, b) => b.record.time.localeCompare(a.record.time))
  const agents = Object.create(null)
  for (const { record } of entries) agents[record.agent] = (agents[record.agent] ?? 0) + 1
  return { since: from, total: entries.length, agents, entries }
}
