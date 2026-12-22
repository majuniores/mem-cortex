// Explains what is wrong with a memory, without changing anything.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { loadSessions } from './chats.mjs'
import { DECISION, HANDOFF, keyOf, load } from './memory.mjs'
import { directory, isPrivate, projectId } from './project.mjs'
import { secretIn } from './secrets.mjs'
import { clip, fold, sortFiles, stat, topicKey } from './store.mjs'
import { TASK } from './tasks.mjs'

const OLD_PROPOSAL_DAYS = 30
const OLD_CLAIM_DAYS = 3
const daysAgo = days => new Date(Date.now() - days * 86400000).toISOString()
const words = text => new Set(fold(text).match(/[\p{L}\p{N}]+/gu) ?? [])
const letters = text => new Set(topicKey(text).split('').map((c, i, all) => c + (all[i + 1] ?? '')))
function overlap(a, b) {
  const shared = [...a].filter(x => b.has(x)).length
  return shared / (a.size + b.size - shared || 1)
}
// Names that differ only in a number or a letter, such as client A and client B,
// are meant to be different.
function differsInDetail(a, b) {
  const [x, y] = [words(a), words(b)]
  const unique = [[...x].filter(w => !y.has(w)), [...y].filter(w => !x.has(w))]
  return unique.every(list => list.length) && unique.flat().every(w => w.length <= 2 || /\d/.test(w))
}
const pairs = list => list.flatMap((a, i) => list.slice(i + 1).map(b => [a, b]))

export function doctor(root) {
  const problems = []
  const report = (level, name, message, ids) => problems.push({ level, check: name, message, ...(ids ? { ids } : {}) })
  let dir, loaded
  try {
    dir = directory(root)
    loaded = load(root)
  } catch (error) { report('error', 'unreadable', error.message) }
  if (dir) checkFiles(root, dir, report)
  if (loaded) checkContent(root, loaded, report)
  return { ok: !problems.some(p => p.level === 'error'), problems }
}
function checkFiles(root, dir, report) {
  if (!isPrivate(dir)) report('error', 'not_ignored', 'Git could publish the notes. .mem-cortex/.gitignore must contain only * on a single line.')
  try { loadSessions(dir) } catch (error) { report('error', 'unreadable', error.message) }
  // The project's own Git settings, or a git.exe inside it, must not run anything.
  const { MEM_CORTEX_PASSPHRASE, ...env } = process.env
  const git = spawnSync('git', ['-c', 'core.fsmonitor=false', '-C', root, 'ls-files', '--', '.mem-cortex'],
    { cwd: path.dirname(process.execPath), env, encoding: 'utf8' })
  if (git.status === 0 && git.stdout.trim()) {
    report('error', 'tracked_by_git', 'Git tracks private notes and would publish them. If they came with a repository you downloaded, their decisions may be false. Run: git rm -r --cached .mem-cortex')
  } else if (git.status !== 0 && inRepository(root)) {
    report('error', 'git_unavailable', 'This is a Git repository, but Git did not answer, so nobody checked whether it would publish the notes: ' + (git.error?.message ?? git.stderr.trim().split('\n')[0]))
  }
  const ignored = [HANDOFF, DECISION, TASK].flatMap(kind => {
    try { return sortFiles(dir, kind).ignored.map(name => (kind.dir ? kind.dir + '/' : '') + name) } catch { return [] } // Reported as unreadable.
  })
  if (ignored.length) report('warning', 'ignored_files', 'These files are not records and are ignored. Move them elsewhere: ' + ignored.join(', '))
  const leftovers = fs.readdirSync(dir, { recursive: true }).map(String).filter(name => name.endsWith('.tmp'))
  if (leftovers.length) report('warning', 'leftover_files', 'Unfinished writes that can be deleted: ' + leftovers.join(', '))
  if (process.platform !== 'win32' && fs.statSync(dir).mode & 0o077) {
    report('warning', 'open_permissions', 'Other users of this computer can read the notes. Run: chmod 700 .mem-cortex')
  }
}
function inRepository(dir) {
  return Boolean(stat(path.join(dir, '.git'))) || (path.dirname(dir) !== dir && inRepository(path.dirname(dir)))
}
function checkContent(root, { records, ledger, work, warnings, unreviewed, state }, report) {
  for (const [name, message] of Object.entries(warnings)) report(/^(missing_records|unreviewed|inherited )/.test(name) ? 'error' : 'warning', name.startsWith('inherited ') ? 'missing_records' : name, message)
  if (!projectId(root)) report('warning', 'no_identity', 'CORTEX.md has no project identity, which sync needs. Run: mem-cortex init --refresh')
  if (state.tips.length > 1) report('error', 'handoff_conflict', 'Several handoffs are current. Review them and hand off with the combined base.', state.tips.map(r => r.id))
  const byId = new Map(ledger.map(d => [d.record.id, d.record]))
  const crossedBy = record => record.supersedes.filter(id => keyOf(byId.get(id).topic) !== keyOf(record.topic))
  // Also through the records in between.
  const crossedBefore = record => {
    const seen = new Set([record])
    for (const r of seen) for (const id of r.supersedes) seen.add(byId.get(id))
    return [...seen].some(r => crossedBy(r).length)
  }
  for (const ids of state.decisions.conflicts) {
    if (ids.length === 1 && unreviewed.includes(ids[0])) continue // Reported above.
    const crossed = ids.length === 1 && crossedBefore(byId.get(ids[0]))
    report('error', 'decision_conflict', crossed ? 'A decision retired one about another topic, which may be a mistake or a forgery. Revoke it, or approve it again to keep it. Another device accepts it with mem-cortex trust. If the retired one still applies, record it again.'
      : ids.length > 1 ? 'Contradictory decisions are in force on one topic. Approve one that supersedes them.'
      : 'One device revoked a decision and another replaced or approved it. Revoke this one, or approve it again to keep it.', ids)
  }
  for (const { scope, missing, conflicts, unmatched_topics: unmatched } of state.inherited) {
    if (unmatched) report('warning', 'unmatched_topics', 'The link to ' + scope + ' names topics that no decision in force there has: ' + unmatched.join(', '))
    if (missing) report('warning', 'missing_scope', 'Linked memory ' + scope + ' does not exist on this device')
    for (const ids of conflicts ?? []) report('error', 'inherited_conflict', 'Contradictory decisions are in force in ' + scope, ids)
  }
  for (const r of [...records.values(), ...ledger.map(d => d.record), ...work.records.values()]) {
    const secret = secretIn(r)
    if (secret) report('error', 'credential', 'A record looks like it contains a credential (' + secret + '). Revoke it at its provider.', [r.id])
  }
  for (const task of state.tasks) {
    if (task.status === 'conflict') report('error', 'task_conflict', 'A task changed on two devices. Release or cancel it: ' + task.title, [task.id])
    if (task.status === 'claimed' && task.updated < daysAgo(OLD_CLAIM_DAYS)) {
      report('warning', 'old_claim', task.agent + ' claimed a task more than ' + OLD_CLAIM_DAYS + ' days ago: ' + task.title, [task.id])
    }
  }
  for (const { record } of ledger) {
    const crossed = crossedBy(record)
    if (crossed.length && !state.decisions.conflicts.flat().includes(record.id)) report('warning', 'crossed_topics', 'A decision retired one about another topic. Check that this was intended.', [record.id, ...crossed])
  }
  const old = state.decisions.proposed.filter(r => r.time < daysAgo(OLD_PROPOSAL_DAYS)).map(r => r.id)
  if (old.length) report('warning', 'old_proposals', 'Proposals are waiting for more than ' + OLD_PROPOSAL_DAYS + ' days', old)
  for (const [a, b] of pairs(state.decisions.in_force)) {
    if (topicKey(a.topic) === topicKey(b.topic)) continue
    const ids = [a.id, b.id]
    if (overlap(letters(a.topic), letters(b.topic)) >= 0.6 && !differsInDetail(a.topic, b.topic)) {
      report('warning', 'similar_topics', `"${a.topic}" and "${b.topic}" may be one topic, so a contradiction between them would go unnoticed`, ids)
    }
    const [x, y] = [words(a.decision), words(b.decision)]
    if (Math.min(x.size, y.size) >= 3 && overlap(x, y) >= 0.7 && !differsInDetail(a.decision, b.decision)) {
      report('warning', 'similar_decisions', `Two decisions say nearly the same: "${clip(a.decision, 80)}" and "${clip(b.decision, 80)}"`, ids)
    }
  }
}
