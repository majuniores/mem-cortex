// Explains what is wrong with a memory, without changing anything.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { load } from './memory.mjs'
import { directory, projectId } from './project.mjs'
import { findSecret } from './secrets.mjs'
import { fold, topicKey } from './store.mjs'

const OLD_PROPOSAL_DAYS = 30
const OLD_CLAIM_DAYS = 3
const daysAgo = days => new Date(Date.now() - days * 86400000).toISOString()
const words = text => new Set(fold(text).match(/[\p{L}\p{N}]+/gu) ?? [])
const letters = text => new Set(topicKey(text).split('').map((c, i, all) => c + (all[i + 1] ?? '')))
function overlap(a, b) {
  const shared = [...a].filter(x => b.has(x)).length
  return shared / (a.size + b.size - shared || 1)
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
  const git = spawnSync('git', ['ls-files', '--', '.mem-cortex'], { cwd: root, encoding: 'utf8' })
  if (git.status === 0 && git.stdout.trim()) {
    report('error', 'tracked_by_git', 'Git tracks private notes and would publish them. Run: git rm -r --cached .mem-cortex')
  }
  const leftovers = fs.readdirSync(dir, { recursive: true }).map(String).filter(name => name.endsWith('.tmp'))
  if (leftovers.length) report('warning', 'leftover_files', 'Unfinished writes that can be deleted: ' + leftovers.join(', '))
  if (process.platform !== 'win32' && fs.statSync(dir).mode & 0o077) {
    report('warning', 'open_permissions', 'Other users of this computer can read the notes. Run: chmod 700 .mem-cortex')
  }
}
function checkContent(root, { records, ledger, work, state }, report) {
  if (!projectId(root)) report('warning', 'no_identity', 'CORTEX.md has no project identity, which sync needs. Run: mem-cortex init --refresh')
  if (state.tips.length > 1) report('error', 'handoff_conflict', 'Several handoffs are current. Review them and hand off with the combined base.', state.tips.map(r => r.id))
  for (const ids of state.decisions.conflicts) report('error', 'decision_conflict', 'Contradictory decisions are in force on one topic. Approve one that supersedes them.', ids)
  for (const { scope, missing, conflicts } of state.inherited) {
    if (missing) report('warning', 'missing_scope', 'Linked memory ' + scope + ' does not exist on this device')
    for (const ids of conflicts ?? []) report('error', 'inherited_conflict', 'Contradictory decisions are in force in ' + scope, ids)
  }
  for (const r of [...records.values(), ...ledger.map(d => d.record), ...work.records.values()]) {
    const secret = findSecret(Object.values(r).filter(v => typeof v === 'string').join('\n'))
    if (secret) report('error', 'credential', 'A record looks like it contains a credential (' + secret + '). Revoke it at its provider.', [r.id])
  }
  for (const task of state.tasks) {
    if (task.status === 'conflict') report('error', 'task_conflict', 'A task changed on two devices. Release or cancel it: ' + task.title, [task.id])
    if (task.status === 'claimed' && task.updated < daysAgo(OLD_CLAIM_DAYS)) {
      report('warning', 'old_claim', task.agent + ' claimed a task more than ' + OLD_CLAIM_DAYS + ' days ago: ' + task.title, [task.id])
    }
  }
  const byId = new Map(ledger.map(d => [d.record.id, d.record]))
  for (const { record } of ledger) {
    const crossed = record.supersedes.filter(id => topicKey(byId.get(id).topic) !== topicKey(record.topic))
    if (crossed.length) report('warning', 'crossed_topics', 'A decision retired one about another topic. Check that this was intended.', [record.id, ...crossed])
  }
  const old = state.decisions.proposed.filter(r => r.time < daysAgo(OLD_PROPOSAL_DAYS)).map(r => r.id)
  if (old.length) report('warning', 'old_proposals', 'Proposals are waiting for more than ' + OLD_PROPOSAL_DAYS + ' days', old)
  for (const [a, b] of pairs(state.decisions.in_force)) {
    if (topicKey(a.topic) === topicKey(b.topic)) continue
    const ids = [a.id, b.id]
    if (overlap(letters(a.topic), letters(b.topic)) >= 0.6) {
      report('warning', 'similar_topics', `"${a.topic}" and "${b.topic}" may be one topic, so a contradiction between them would go unnoticed`, ids)
    }
    const [x, y] = [words(a.decision), words(b.decision)]
    if (Math.min(x.size, y.size) >= 3 && overlap(x, y) >= 0.7) report('warning', 'similar_decisions', 'Two decisions say nearly the same', ids)
  }
}
