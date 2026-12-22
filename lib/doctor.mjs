// Explains what is wrong with a memory, without changing anything.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { loadSessions } from './chats.mjs'
import { DECISION, HANDOFF, load, sameTopic } from './memory.mjs'
import { directory, isPrivate, projectId } from './project.mjs'
import { secretIn } from './secrets.mjs'
import { clip, fold, sortFiles, stat, topicLook } from './store.mjs'
import { TASK } from './tasks.mjs'

const OLD_PROPOSAL_DAYS = 30
const OLD_CLAIM_DAYS = 3
const daysAgo = days => new Date(Date.now() - days * 86400000).toISOString()
const words = text => new Set(fold(text).match(/[\p{L}\p{N}]+/gu) ?? [])
const letters = text => new Set(topicLook(text).split('').map((c, i, all) => c + (all[i + 1] ?? '')))
// Big histories compare millions of pairs, so most must be ruled out by size.
function overlap(a, b, least) {
  const [small, big] = a.size < b.size ? [a, b] : [b, a]
  if (small.size < least * big.size) return 0
  let shared = 0
  for (const x of small) if (big.has(x)) shared++
  return shared / (a.size + b.size - shared || 1)
}
// Names that differ only in a number or a letter, such as client A and client B,
// are meant to be different.
const detail = word => word.length <= 2 || /\d/.test(word)
function differsInDetail(x, y) {
  const unique = [[...x].filter(w => !y.has(w)), [...y].filter(w => !x.has(w))]
  return unique.every(list => list.length) && unique.flat().every(detail)
}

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
  let ignoredByGit
  try { ignoredByGit = isPrivate(dir) } catch (error) { report('error', 'unreadable', error.message) }
  if (ignoredByGit === false) report('error', 'not_ignored', 'Git could publish the notes. .mem-cortex/.gitignore must contain only * on a single line.')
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
  if (process.platform === 'win32') checkWindowsAccess(dir, report)
  else if (fs.statSync(dir).mode & 0o077) {
    report('warning', 'open_permissions', 'Other users of this computer can read the notes. Run: chmod 700 .mem-cortex')
  }
}
// Ask for SIDs, not localized group names. An allow rule is a reason to
// review permissions, not proof of effective access by a particular account.
function checkWindowsAccess(dir, report) {
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  // Use the framework directly so this also works with a restricted PATH
  // and without loading a PowerShell module from the user's profile.
  const script = `
    $ErrorActionPreference = 'Stop'
    $acl = [System.IO.Directory]::GetAccessControl($env:MC_DIRECTORY)
    $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
    foreach ($rule in $rules) {
      if ([int]$rule.AccessControlType -ne 0) { continue }
      if (([int]$rule.FileSystemRights -band 1) -eq 0) { continue }
      if (@('S-1-1-0','S-1-5-11','S-1-5-32-545') -contains $rule.IdentityReference.Value) { exit 2 }
    }
    exit 0`
  const { SystemRoot, TEMP, TMP } = process.env
  const result = spawnSync(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    { env: { SystemRoot, TEMP, TMP, MC_DIRECTORY: dir }, cwd: path.dirname(shell), timeout: 5000, windowsHide: true })
  if (result.status === 2) report('warning', 'open_permissions', 'A broad Windows group has a read grant. Review Security permissions and inheritance on .mem-cortex.')
  else if (result.status !== 0) report('warning', 'permissions_unchecked', 'Could not inspect Windows permissions (' + (result.error?.code ?? result.status) + '). Check .mem-cortex in Properties > Security.')
}
function inRepository(dir) {
  return Boolean(stat(path.join(dir, '.git'))) || (path.dirname(dir) !== dir && inRepository(path.dirname(dir)))
}
function checkContent(root, { records, ledger, work, warnings, unreviewed, state }, report) {
  for (const [name, message] of Object.entries(warnings)) report(/^(missing_records|changed_records|damaged_list|unreviewed|inherited )/.test(name) ? 'error' : 'warning', name.startsWith('inherited ') ? (state.inherited.some(s => s.missing && name === 'inherited ' + s.scope) ? 'missing_scope' : / records are missing /.test(message) ? 'missing_records' : 'linked_memory') : name, message)
  if (!projectId(root)) report('warning', 'no_identity', 'CORTEX.md has no project identity, which sync needs. Run: mem-cortex init --refresh')
  if (state.tips.length > 1) report('error', 'handoff_conflict', 'Several handoffs are current. Review them and hand off with the combined base.', state.tips.map(r => r.id))
  const byId = new Map(ledger.map(d => [d.record.id, d.record]))
  const crossedBy = record => record.supersedes.filter(id => !sameTopic(byId.get(id).topic, record.topic))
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
  for (const { scope, conflicts, unmatched_topics: unmatched, similar_topics: similar } of state.inherited) {
    if (unmatched) report('warning', 'unmatched_topics', 'The link to ' + scope + ' names topics that no decision in force there has: ' + unmatched.join(', '))
    if (similar) report('warning', 'similar_topics', 'These topics of ' + scope + ' look the same as one here but use another alphabet, so both apply. Rename one if they are the same: ' + similar.join(', '))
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
  const conflicting = new Set(state.decisions.conflicts.flat())
  for (const { record } of ledger) {
    const crossed = crossedBy(record)
    if (crossed.length && !conflicting.has(record.id)) report('warning', 'crossed_topics', 'A decision retired one about another topic. Check that this was intended.', [record.id, ...crossed])
  }
  const old = state.decisions.proposed.filter(r => r.time < daysAgo(OLD_PROPOSAL_DAYS)).map(r => r.id)
  if (old.length) report('warning', 'old_proposals', 'Proposals are waiting for more than ' + OLD_PROPOSAL_DAYS + ' days', old)
  const list = state.decisions.in_force.map(r => ({ ...r, letters: letters(r.topic), topics: words(r.topic), words: words(r.decision) }))
  for (const [a, b] of similarPairs(list, 'letters', 0.6, 1)) {
    if (!sameTopic(a.topic, b.topic) && !differsInDetail(a.topics, b.topics)) {
      report('warning', 'similar_topics', `"${a.topic}" and "${b.topic}" may be one topic, so a contradiction between them would go unnoticed`, [a.id, b.id])
    }
  }
  for (const [a, b] of similarPairs(list, 'words', 0.7, 3)) {
    if (!sameTopic(a.topic, b.topic) && !differsInDetail(a.words, b.words)) {
      report('warning', 'similar_decisions', `Two decisions say nearly the same: "${clip(a.decision, 80)}" and "${clip(b.decision, 80)}"`, [a.id, b.id])
    }
  }
}

// Jaccard similarity >= t requires at least ceil(t * size) common tokens
// in each set. In a shared order the first common token must therefore
// occur in both prefixes. Put rare tokens first to skip unrelated pairs.
function* similarPairs(list, field, threshold, minimum) {
  const frequency = new Map()
  for (const r of list) for (const token of r[field]) frequency.set(token, (frequency.get(token) ?? 0) + 1)
  const order = (a, b) => frequency.get(a) - frequency.get(b) || (a < b ? -1 : a > b ? 1 : 0)
  const index = new Map()
  for (const b of list) {
    const tokens = b[field]
    if (tokens.size < minimum) continue
    const count = tokens.size - Math.ceil(threshold * tokens.size) + 1
    // Equal-sized word sets with the same non-detail words differ only in
    // details unless their full sets match. Skip entire numbered series.
    const all = [...(field === 'letters' ? b.topics : b.words)].sort()
    const series = JSON.stringify([all.length, all.filter(w => !detail(w))])
    const exact = JSON.stringify(all)
    const seen = new Set()
    for (const token of [...tokens].sort(order).slice(0, count)) {
      if (!index.has(token)) index.set(token, new Map())
      const groups = index.get(token)
      for (const [key, group] of groups) {
        const candidates = key === series ? group.exact.get(exact) ?? [] : group.all
        for (const a of candidates) {
          if (seen.has(a)) continue
          seen.add(a)
          if (overlap(a[field], tokens, threshold) >= threshold) yield [a, b]
        }
      }
      if (!groups.has(series)) groups.set(series, { all: [], exact: new Map() })
      const group = groups.get(series)
      group.all.push(b)
      if (!group.exact.has(exact)) group.exact.set(exact, [])
      group.exact.get(exact).push(b)
    }
  }
}
