// Handoffs and decisions: the current state, how it changes, and how to query it.
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { loadSessions, searchSessions } from './chats.mjs'
import { linksMissing, readLinks } from './links.mjs'
import { append, changedIn, checkMarker, copied, copiedFrom, damagedEntry, directory, isTrusted, keepPlace, known, lostRecords, openScope, projectId, scopeExists, scopeOf, unknownOrigin } from './project.mjs'
import { redact } from './secrets.mjs'
import { activeTasks, loadTasks, TASK } from './tasks.mjs'
import { check, cleanId, clip, fold, hasContent, hasRecords, legacyTopicKeys, lineage, nameOf, newest, onlyFields, readAll, settled, splitList, topicKey, topicLook, withLock } from './store.mjs'

// A record that retires one whose topic holds a credential has it removed.
const keys = new Map() // Every decision is compared more than once.
function keysOf(topic) {
  if (!keys.has(topic)) {
    if (keys.size > 20000) keys.clear()
    const clean = redact(topic)
    keys.set(topic, { key: topicKey(clean), look: topicLook(clean) })
  }
  return keys.get(topic)
}
export const keyOf = topic => keysOf(topic).key
// Inside one memory, two topics nobody can tell apart are one.
export const sameTopic = (a, b) => keyOf(a) === keyOf(b) || keysOf(a).look === keysOf(b).look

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
  if (dir) keepPlace(root)
  const records = readAll(dir, HANDOFF)
  const { used } = lineage(records, 'parents')
  const tips = [...records.values()].filter(r => !used.has(r.id))
  const { ledger: own, decisions, disputed, unreviewed, migration } = examine(root, dir)
  const ledger = own.map(d => mark(disputed, d))
  const inherited = inherit(root, decisions.in_force, disputed)
  const work = loadTasks(dir)
  const tasks = activeTasks(work.tasks)
  const missing = lostRecords(root)
  const differs = changedIn(root)
  const changed = [[HANDOFF, records], [DECISION, new Map(own.map(d => [d.record.id, d.record]))], [TASK, work.records]]
    .flatMap(([kind, all]) => [...all.values()].filter(r => differs(kind, r)).map(r => nameOf(kind, r.id)))
  const damaged = damagedEntry(root)
  // Decisions that apply are reported on their own, as a conflict.
  const strays = settled(() => {
    const { records: noted } = known(root)
    return !noted ? [] : [...[...records.values()].map(r => [HANDOFF, r]), ...own.filter(d => d.state === 'proposed').map(d => [DECISION, d.record]), ...[...work.records.values()].map(r => [TASK, r])]
      .map(([kind, r]) => nameOf(kind, r.id)).filter(name => !noted.has(name))
  })
  const conflictIn = [...(missing.length || damaged ? ['missing_records'] : []), ...(changed.length ? ['changed_records'] : []), ...(tips.length > 1 ? ['handoffs'] : []), ...(decisions.conflicts.length ? ['decisions'] : []),
    ...(inherited.some(s => s.conflicts?.length || s.warning) ? ['inherited'] : []),
    ...(tasks.some(task => task.status === 'conflict') ? ['tasks'] : [])]
  const inForce = rulesOf({ decisions, inherited })
  const warnings = {
    ...(migration ? { topic_migration: migration } : {}),
    ...(damaged ? { damaged_list: damagedList } : {}),
    ...(changed.length ? { changed_records: 'These records no longer say what they said when this device saved them: ' + changed.slice(0, 5).join(', ') + '. Import a copy that has them to restore them. To accept them as they are, ask the user to run: mem-cortex trust' } : {}),
    ...(missing.length ? { missing_records: `${missing.length} records are missing from .mem-cortex, so something older may look current: ${missing.slice(0, 5).join(', ')}. They were deleted, or a save was interrupted. Restore them with import or sync. To accept the loss, ask the user to run: mem-cortex trust${hasRecords(dir) ? '' : '. If this is another project made from the same template, run: mem-cortex init --new-identity'}` } : {}),
    ...(unreviewed.length ? { unreviewed: 'These decisions were not recorded or imported on this device, so they may be false. They may have come with git pull or by hand: ' + unreviewed.slice(0, 5).join(', ') + '. Ask the user to review them, then accept only some with mem-cortex trust ID,ID, or all with mem-cortex trust. A decision that is wrong can be revoked. After a wrong revocation, record the decision again.' } : {}),
    ...(strays.length ? { stray_records: 'These records were not written or imported on this device, so they may be false: ' + strays.slice(0, 5).join(', ') + '. They cannot be shared until the user reviews them and runs mem-cortex trust ID,ID, or mem-cortex trust for all.' } : {}),
    ...(linksMissing(root) ? { missing_links: 'This project had links to shared memories that this device cannot find, so inherited decisions are missing. Check MEM_CORTEX_HOME, or link again.' } : {}),
    ...(!isTrusted(root) && copiedFrom(root) ? { copied_folder: copied } : hasContent(dir) && !isTrusted(root) ? { unknown_origin: unknownOrigin } : {}),
    ...Object.fromEntries(inherited.filter(s => s.warning).map(s => ['inherited ' + s.scope, 'In ' + s.scope + ': ' + s.warning]))
  }
  const warning = Object.values(warnings).join(' ')
  const outdated = outdatedTips(tips, [...inForce, ...own.filter(d => d.state === 'revoked').map(d => d.record)])
  return { records, ledger, work, disputed, warnings, unreviewed, strays, missing, changed, state: {
    project: { name: scopeOf(root) ?? path.basename(root), id: projectId(root), path: root },
    status: conflictIn.length ? 'conflict' : tips.length || inForce.length || tasks.length ? 'ready' : 'empty',
    conflict_in: conflictIn, base: baseOf(tips, inForce), ...(warning ? { warning } : {}), ...(outdated.length ? { outdated_handoffs: { note: 'These handoffs were written before decisions on these topics. Where they differ, the decision applies.', handoffs: outdated } } : {}), tips, decisions, inherited, tasks } }
}
const damagedList = 'The list this device keeps of the records of this memory is damaged, so a loss would go unnoticed. Ask the user to review the decisions in force and then run: mem-cortex trust'
// A handoff keeps its text after a decision changes what it says. One dated in the
// future came from a wrong clock, so its date says nothing.
const soon = () => new Date(Date.now() + 300000).toISOString()
const outdatedTips = (tips, decided) => tips.map(({ id, time }) => ({ id, topics: [...new Set(decided.filter(r => r.time > time || time > soon()).map(r => r.topic))] }))
  .filter(tip => tip.topics.length)
// The ledger of one memory with everything the user should settle in it.
function examine(root, dir) {
  if (dir) keepPlace(root)
  const ledger = decisionsOf(readAll(dir, DECISION))
  const unreviewed = settled(() => {
    const { records } = known(root)
    return !records ? [] : ledger.filter(d => ['in_force', 'revoked'].includes(d.state) && !records.has(nameOf(DECISION, d.record.id))).map(d => d.record.id)
  })
  const { accepted, legacyTopics } = known(root)
  const crossed = crossing(ledger, accepted)
  const decisions = summary(ledger, [...contested(ledger).keys(), ...crossed.keys(), ...unreviewed])
  const prior = decisions.in_force.filter(r => legacyTopics.has(nameOf(DECISION, r.id)))
  const migration = migrationNotice(prior, ledger, legacyTopics)
  return { ledger, decisions, migration, unreviewed, crossed, disputed: disputesIn(ledger, decisions.conflicts, crossed) }
}
// Problems of a memory, for every answer that shows its records.
const noticeOf = state => ({ status: state.status, conflict_in: state.conflict_in, ...(state.warning ? { warning: state.warning } : {}),
  ...(state.outdated_handoffs ? { outdated_handoffs: state.outdated_handoffs } : {}) })
const rulesOf = state => [...state.decisions.in_force, ...state.inherited.flatMap(s => s.in_force)]
// Decisions in force from linked scopes, closest first. A topic settled closer
// to the project hides the same topic further away.
function inherit(root, own, disputed) {
  const settled = new Set(own.map(r => keyOf(r.topic)))
  return readLinks(root).map(({ scope, topics }) => {
    if (!scopeExists(scope)) return { scope, missing: true, in_force: [], warning: 'This linked memory is not on this device, so its decisions are not here and those of another memory may apply in their place. Restore it, or unlink it.' }
    let shared, trouble
    try {
      const from = openScope(scope)
      const theirs = examine(from, directory(from))
      const missing = lostRecords(from), differs = changedIn(from)
      const changed = theirs.ledger.filter(d => differs(DECISION, d.record))
      const doubt = hasContent(directory(from)) && !isTrusted(from) && !damagedEntry(from)
      trouble = [
        ...(theirs.migration ? ['Topic comparison changed. Review the decisions in ' + scope + ' with decisions --scope ' + scope] : []),
        ...(doubt ? [(copiedFrom(from) ? copied : unknownOrigin) + ' --scope ' + scope] : []),
        ...(damagedEntry(from) ? [damagedList + ' --scope ' + scope] : []),
        ...(missing.length ? [missing.length + ' records are missing from this shared memory, so an older decision may look current. Run doctor with --scope ' + scope] : []),
        ...(changed.length ? [changed.length + ' decisions no longer say what they said when this device saved them. Run doctor with --scope ' + scope] : [])].join(' ')
      shared = theirs.decisions
      for (const [id, others] of theirs.disputed) disputed.set(id, others)
    } catch (error) {
      throw new Error('In linked scope ' + scope + ': ' + error.message)
    }
    const allowed = topics && new Set(topics.map(keyOf))
    const visible = shared.in_force.filter(r => !allowed || allowed.has(keyOf(r.topic)))
    const inForce = visible.filter(r => !settled.has(keyOf(r.topic)))
    const ids = new Set(inForce.map(r => r.id))
    const everywhere = new Set(shared.in_force.map(r => r.id))
    const topicsThere = new Set(shared.in_force.map(r => keyOf(r.topic)))
    const similar = inForce.filter(r => own.some(o => sameTopic(o.topic, r.topic))).map(r => r.topic)
    const unmatched = (topics ?? []).filter(topic => !topicsThere.has(keyOf(topic)))
    const result = { scope, in_force: inForce,
      overridden: visible.filter(r => !ids.has(r.id)).map(r => r.topic),
      conflicts: shared.conflicts.filter(group => group.every(id => ids.has(id) || !everywhere.has(id))),
      ...(similar.length ? { similar_topics: similar } : {}),
      ...(unmatched.length ? { unmatched_topics: unmatched } : {}),
      ...(trouble ? { warning: trouble } : {}) }
    for (const r of visible) settled.add(keyOf(r.topic))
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
// from elsewhere. Looks through the whole history of what applies now, up to what
// the user accepted here, because a second record could hide the first.
function crossing(ledger, accepted) {
  const byId = new Map(ledger.map(d => [d.record.id, d.record]))
  const found = new Map()
  for (const { state, record } of ledger) {
    if (!['in_force', 'revoked'].includes(state)) continue
    const crossed = new Set()
    const seen = new Set([record.id])
    for (const id of seen) {
      if (accepted.has(id)) continue
      for (const older of byId.get(id).supersedes) {
        if (byId.get(older).status === 'approved' && !sameTopic(byId.get(older).topic, byId.get(id).topic)) crossed.add(older)
        seen.add(older)
      }
    }
    if (crossed.size) found.set(record.id, [...crossed])
  }
  return found
}
// Which records each contested decision disagrees with.
function disputesIn(ledger, conflicts, crossed) {
  const revoked = contested(ledger)
  return new Map(conflicts.flatMap(group => group.map(id =>
    [id, [...group.filter(other => other !== id), ...(revoked.get(id) ?? []), ...(crossed.get(id) ?? [])]])))
}
export const mark = (disputed, d) => disputed.has(d.record.id) ? { ...d, contested: true, conflict_with: disputed.get(d.record.id) } : d
// Groups what shares a key or a look.
// Explain changes in grouping without changing the ledger or clearing conflicts.
function migrationNotice(prior, ledger, legacy) {
  if (!legacy.size) return null
  const earlier = topic => legacyTopicKeys(redact(topic))
  const changed = (from, to) => byTopic(prior, from)
    .filter(group => group.length > 1 && byTopic(group, to).length > 1).flat().map(r => r.id)
  const split = changed(earlier, keysOf)
  const joined = changed(keysOf, earlier)
  const old = new Map(ledger.filter(d => legacy.has(nameOf(DECISION, d.record.id))).map(d => [d.record.id, d.record]))
  const retired = new Set()
  for (const r of old.values()) for (const id of r.supersedes) {
    const target = old.get(id)
    if (target && !sameTopic(r.topic, target.topic) && byTopic([r, target], earlier).length === 1) {
      retired.add(r.id).add(id)
    }
  }
  const changes = [
    split.length && 'Earlier rules grouped these decisions. They now apply separately: ' + split.join(', '),
    joined.length && 'Earlier rules separated these decisions. They now conflict: ' + joined.join(', '),
    retired.size && 'A replacement now crosses topics that earlier rules grouped: ' + [...retired].join(', ')
  ].filter(Boolean)
  return changes.length ? 'Topic comparison changed since 0.7.2. ' + changes.join('. ') +
    '. Review with decisions. Resolve conflicts separately and confirm reviewed IDs with trust ID,ID.' : null
}
function byTopic(records, compare = keysOf) {
  const groups = new Map()
  for (const r of records) {
    const { key, look } = compare(r.topic)
    const [a, b] = [groups.get('key ' + key), groups.get('look ' + look)]
    const group = a ?? b ?? []
    if (a && b && a !== b) {
      a.push(...b)
      for (const [name, value] of groups) if (value === b) groups.set(name, a)
    }
    group.push(r)
    groups.set('key ' + key, group).set('look ' + look, group)
  }
  return [...new Set(groups.values())]
}
function summary(ledger, disputes) {
  const pick = state => ledger.filter(d => d.state === state).map(d => d.record)
  const inForce = pick('in_force')
  const conflicts = byTopic(inForce).filter(group => group.length > 1).map(group => group.map(r => r.id))
  const listed = new Set(conflicts.flat())
  for (const id of disputes) if (!listed.has(id)) { conflicts.push([id]); listed.add(id) }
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
    const failed = append(root, HANDOFF, record)
    const after = load(root).state
    // A shared memory has its own writers. The base returned covers only what
    // this agent read, so its next handoff waits for a new resume.
    const base = baseOf(after.tips, rulesOf(state))
    const warnings = [
      ...(failed ? [failed] : []),
      ...(base !== after.base ? ['Saved, but a shared decision in force changed while saving. Resume and check your work against it.'] : []),
      ...(after.conflict_in.length ? ['Saved, but there are unresolved conflicts in: ' + after.conflict_in.join(', ') + '. Ask the user to settle them.'] : [])]
    return { saved: record.id, status: after.status, base, ...(warnings.length ? { warning: warnings.join(' ') } : {}) }
  })
}
export const decide = (root, data) => record(root, () => data)
// prepare sees the same state the write is checked against.
function record(root, prepare) {
  return withLock(directory(root, true), () => {
    const loaded = load(root)
    const { ledger, state, missing } = loaded
    const { supersedes, status = 'proposed', ...data } = prepare(loaded)
    onlyFields(data, DECISION.texts)
    check(status === 'proposed' || !missing.some(name => name.startsWith('decisions/')),
      'Decisions are missing from this memory, so an older one may look current. Restore them with import or sync, or accept the loss with mem-cortex trust, before approving or revoking.')
    const targets = splitList(supersedes).map(cleanId)
    const altered = targets.filter(id => loaded.changed.includes(nameOf(DECISION, id)))
    const record = { version: 1, id: randomUUID(), supersedes: targets, time: new Date().toISOString(), status, ...data }
    DECISION.check(record)
    check(typeof data.topic === 'string', 'Missing or invalid topic')
    for (const id of targets) {
      const target = ledger.find(d => d.record.id === id)
      check(target && ['in_force', 'proposed'].includes(target.state), 'Unknown or already retired decision: ' + id)
      check(status === 'revoked' || !altered.includes(id),
        'This decision no longer says what it said when this device saved it. Restore it or review it and run mem-cortex trust ' + id + ' before replacing it.')
      check(sameTopic(target.record.topic, data.topic),
        'A decision can only supersede one on the same topic. That one is about: ' + redact(target.record.topic))
    }
    const rivals = status === 'approved' ? state.decisions.in_force
      .filter(r => sameTopic(r.topic, data.topic) && !targets.includes(r.id)).map(r => r.id) : []
    check(!rivals.length, 'This topic already has a decision in force. Confirm the change, then add it to supersedes: ' + rivals.join(','))
    // Confirming a contested decision also answers the revocation.
    const disputes = contested(ledger)
    if (status === 'approved') record.supersedes.push(...new Set(targets.flatMap(id => disputes.get(id) ?? [])))
    // So does replacing or revoking one that retired another topic.
    const { crossed } = examine(root, directory(root))
    // Revocation can retire a leaked credential without endorsing its text.
    // The original digest and the export block must survive it.
    const warning = [
      append(root, DECISION, record, targets.some(id => crossed.has(id)) ? [record.id] : []),
      altered.length ? 'Revoked an altered decision. Its contents remain unverified and export stays blocked. Run mem-cortex doctor. IDs: ' + altered.join(', ') : null
    ].filter(Boolean).join(' ')
    return { saved: record.id, state: load(root).ledger.find(d => d.record.id === record.id).state, ...(warning ? { warning } : {}) }
  })
}
export function approve(root, id, { agent, source, replaces }) {
  return record(root, ({ ledger, state, changed }) => {
    const found = find(ledger, id)
    check(!changed.includes(nameOf(DECISION, found.record.id)), 'This decision no longer says what it said when this device saved it. Import a copy that has it, or review it and run mem-cortex trust ' + found.record.id + ' before approving.')
    // Approving a contested decision again keeps it.
    const kept = state.decisions.conflicts.flat().includes(found.record.id)
    check(found.state === 'proposed' || kept, 'That decision is not a proposal waiting for approval. Its state is ' + found.state + '.')
    const { topic, decision, reason } = found.record
    return { agent, topic: redact(topic), decision: redact(decision), source, ...(reason ? { reason: redact(reason) } : {}), status: 'approved', supersedes: [id, ...splitList(replaces)].join(',') }
  })
}
export function revoke(root, id, { agent, source, reason }) {
  return record(root, ({ ledger }) => {
    const { topic, decision } = find(ledger, id).record
    return { agent, topic: redact(topic), decision: clip('Revoked: ' + redact(decision), 4000), source, ...(reason ? { reason } : {}), status: 'revoked', supersedes: id }
  })
}
function find(ledger, id) {
  const found = ledger.find(d => d.record.id === cleanId(id))
  check(found, 'Unknown decision: ' + id)
  return found
}
export function decisions(root) {
  const { ledger, state } = load(root)
  return { ...noticeOf(state), decisions: ledger, ...state.decisions, inherited: state.inherited }
}
export function listTasks(root, { all } = {}) {
  const { work, state } = load(root)
  return { ...noticeOf(state), tasks: all ? work.tasks : state.tasks }
}
// Decisions in force that approving each proposal would have to replace.
export const rivalsOf = ({ in_force: inForce, proposed }) => Object.fromEntries(proposed.map(({ id, topic }) =>
  [id, inForce.filter(r => sameTopic(r.topic, topic)).map(r => r.id)]))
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
  return { ...noticeOf(state), total: hits.length + choices.length + tasks.length + sessions.length,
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
  const { records, ledger, work, state } = load(root)
  const from = startOf(since)
  const entries = [...[...records.values()].map(record => ({ type: 'handoff', record })),
    ...ledger.map(d => ({ type: 'decision', ...d })),
    ...[...work.records.values()].map(record => ({ type: 'task', record }))]
    .filter(({ record }) => record.time >= from && fold(record.agent).includes(fold(agent)))
    .sort((a, b) => b.record.time.localeCompare(a.record.time))
  const agents = Object.create(null)
  for (const { record } of entries) agents[record.agent] = (agents[record.agent] ?? 0) + 1
  return { ...noticeOf(state), since: from, total: entries.length, agents, entries }
}
