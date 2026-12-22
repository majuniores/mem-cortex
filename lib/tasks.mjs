// Shared work between agents. Every change is a new full snapshot of the task
// that supersedes the previous one, like decisions.
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { append, directory } from './project.mjs'
import { redact } from './secrets.mjs'
import { check, cleanId, clip, fold, isId, lineage, newest, onlyFields, readAll, splitList, TEXT_LIMIT, withLock } from './store.mjs'

export const TASK = { dir: 'tasks', links: 'supersedes', lists: ['depends'], extra: ['status', 'task'], required: 2,
  texts: ['agent', 'title', 'assignee', 'files', 'note'],
  check(r) {
    check(['open', 'claimed', 'done', 'cancelled'].includes(r.status), 'Invalid task status')
    check(isId(r.task) && (r.task === r.id) === !r.supersedes.length, 'Invalid task reference')
  } }
const same = (a, b) => fold(a).trim() === fold(b).trim()
const isActive = task => ['open', 'claimed', 'conflict'].includes(task.status)

// A task whose history split has several tips and the status conflict.
export const loadTasks = dir => arrangeTasks(readAll(dir, TASK))
export function arrangeTasks(records) {
  const { used } = lineage(records, 'supersedes')
  const roots = new Map([...records.values()].filter(r => r.id === r.task).map(r => [r.id, r]))
  for (const r of records.values()) {
    check(roots.has(r.task) && r.supersedes.every(id => records.get(id).task === r.task), 'Task record refers to another task')
  }
  lineage(roots, 'depends')
  const tips = Map.groupBy([...records.values()].filter(r => !used.has(r.id)), r => r.task)
  const status = id => tips.get(id).length > 1 ? 'conflict' : tips.get(id)[0].status
  return { records, tasks: newest(roots.values()).map(root => {
    const current = newest(tips.get(root.id))
    const [latest] = current
    const blockedBy = root.depends.filter(id => status(id) !== 'done')
    return { id: root.id, title: latest.title, status: status(root.id), agent: latest.agent, updated: latest.time,
      ...(latest.assignee ? { assignee: latest.assignee } : {}), ...(latest.files ? { files: fileList(latest.files) } : {}),
      ...(latest.note ? { note: latest.note } : {}), ...(blockedBy.length ? { blocked_by: blockedBy } : {}),
      ...(current.length > 1 ? { versions: current } : {}) }
  }) }
}
export const activeTasks = tasks => tasks.filter(isActive)

const fileList = text => splitList(text).map(file => path.posix.normalize(file.replaceAll('\\', '/')).replace(/^\.\//, ''))
const covers = (outer, inner) => ['.', './', inner].includes(outer) || inner.startsWith(outer.endsWith('/') ? outer : outer + '/')
function overlapping(tasks, id, agent, files) {
  return tasks.filter(t => t.id !== id && t.status === 'claimed' && !same(t.agent, agent)).map(t => ({ task: t.id, agent: t.agent,
    files: files.filter(mine => (t.files ?? []).some(theirs => covers(mine, theirs) || covers(theirs, mine))) }))
    .filter(overlap => overlap.files.length)
}

export function addTask(root, { depends, ...data }) {
  const allowed = ['agent', 'title', 'assignee', 'files', 'note']
  onlyFields(data, allowed)
  return withLock(directory(root, true), () => {
    const dir = directory(root)
    const known = new Set(loadTasks(dir).tasks.map(t => t.id))
    const needed = splitList(depends).map(cleanId)
    for (const id of needed) check(known.has(id), 'Unknown task: ' + id)
    const id = randomUUID()
    const warning = append(root, TASK, { version: 1, id, task: id, supersedes: [], depends: needed, time: new Date().toISOString(), status: 'open', ...data })
    return { task: id, status: 'open', ...(warning ? { warning } : {}) }
  })
}
const outcome = { claim: 'claimed', done: 'done', release: 'open', cancel: 'cancelled' }
export function updateTask(root, { task: given, action, agent, takeOver = false, ...changes }) {
  const id = cleanId(given)
  check(typeof action === 'string' && Object.hasOwn(outcome, action), 'Use action claim, done, release or cancel')
  check(typeof agent === 'string' && agent.trim(), 'Missing or invalid agent')
  onlyFields(changes, ['files', 'note'])
  return withLock(directory(root, true), () => {
    const dir = directory(root)
    const { records, tasks } = loadTasks(dir)
    const task = tasks.find(t => t.id === id)
    check(task, 'Unknown task: ' + id)
    check(isActive(task), 'This task is already ' + task.status + '. Add a new one to continue the work.')
    const held = task.status === 'claimed' && !same(task.agent, agent)
    if (task.status === 'conflict') {
      check(['release', 'cancel'].includes(action), 'This task has a conflict: it changed on two devices. Release or cancel it first.')
    } else {
      check(!held || takeOver, 'This task is claimed by ' + task.agent + '. Only the user should decide to use --take-over in the CLI.')
      check(action !== 'done' || task.status === 'claimed', 'Claim the task before finishing it')
    }
    if (action === 'claim') {
      check(!task.assignee || same(task.assignee, agent) || takeOver, 'This task is assigned to ' + task.assignee)
      check(!task.blocked_by, 'This task is waiting for: ' + task.blocked_by?.join(', '))
    }
    const tips = task.versions ?? [currentRecord(records, id)]
    // Copied text may predate the credential check, and must not block a change.
    const [title, assignee, files, note] = ['title', 'assignee', 'files', 'note'].map(key => tips[0][key] && redact(tips[0][key]))
    // Two versions are two people's work, so neither is dropped.
    const all = {}
    if (tips.length > 1) {
      const notes = tips.filter(r => r.note)
      if (notes.length && changes.note?.trim()) {
        const own = agent + ': ' + changes.note
        const room = TEXT_LIMIT - own.length - 1
        check(room >= 200 * notes.length, 'This note leaves no room for those of both versions. Shorten it.')
        changes.note = own + '\n' + joined(notes, room)
      } else if (notes.length) all.note = joined(notes)
      const paths = [...new Set(tips.flatMap(r => splitList(r.files)))]
      if (paths.length) all.files = redact(paths.join(','))
      check(changes.files !== undefined || (all.files ?? '').length <= TEXT_LIMIT, 'The files of both versions do not fit in one task. Name the ones that matter with --files. The others stay in the history.')
    }
    const record = { version: 1, id: randomUUID(), task: id, supersedes: tips.map(r => r.id), depends: records.get(id).depends,
      time: new Date().toISOString(), status: outcome[action], agent, title,
      ...Object.fromEntries(Object.entries({ assignee, files, note, ...all, ...changes }).filter(([, value]) => value !== undefined)) }
    const failed = append(root, TASK, record)
    const overlaps = action === 'claim' ? overlapping(tasks, id, agent, fileList(record.files)) : []
    const warnings = [
      ...(failed ? [failed] : []),
      ...(overlaps.length ? ['Another agent is changing some of these files. Agree on who goes first.'] : []),
      ...(action === 'claim' && task.status === 'claimed' && !held ? ['This task was already claimed under the same name on ' + task.updated + '. Make sure no other session is working on it.'] : [])]
    return { task: id, status: record.status, ...(overlaps.length ? { overlaps } : {}), ...(warnings.length ? { warning: warnings.join(' ') } : {}) }
  })
}
// Two long notes may not fit in one. Each then keeps its start and says which
// record holds the rest.
function joined(records, limit = TEXT_LIMIT) {
  const groups = [...Map.groupBy(records, r => r.note).values()]
  if (groups.length === 1) {
    const note = redact(records[0].note)
    if (note.length <= limit) return note
    const reference = '... (all of it in tasks/' + records[0].id + '.json)'
    return clip(note, Math.max(0, limit - reference.length)) + reference
  }
  const whole = groups.map(same => clip([...new Set(same.map(r => r.agent))].join(', '), 100) + ': ' + redact(same[0].note))
  if (whole.reduce((sum, text) => sum + text.length + 1, 0) <= limit) return whole.join('\n')
  const room = Math.floor(limit / groups.length) - 80
  return clip(groups.map(([r], i) => whole[i].length <= room ? whole[i] : clip(whole[i], Math.max(room, 0)) + '... (all of it in tasks/' + r.id + '.json)').join('\n'), limit)
}
function currentRecord(records, task) {
  const used = new Set([...records.values()].flatMap(r => r.supersedes))
  return [...records.values()].find(r => r.task === task && !used.has(r.id))
}
