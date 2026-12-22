// Shared work between agents. Every change is a new full snapshot of the task
// that supersedes the previous one, like decisions.
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { directory } from './project.mjs'
import { check, fold, isId, lineage, newest, readAll, splitList, withLock, writeRecord } from './store.mjs'

export const TASK = { dir: 'tasks', links: 'supersedes', lists: ['depends'], extra: ['status', 'task'], required: 2,
  texts: ['agent', 'title', 'assignee', 'files', 'note'],
  check(r) {
    check(['open', 'claimed', 'done', 'cancelled'].includes(r.status), 'Invalid task status')
    check(isId(r.task) && (r.task === r.id) === !r.supersedes.length, 'Invalid task reference')
  } }
const same = (a, b) => fold(a).trim() === fold(b).trim()
const isActive = task => ['open', 'claimed', 'conflict'].includes(task.status)

// A task whose history split has several tips and the status conflict.
export function loadTasks(dir) {
  const records = readAll(dir, TASK)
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
export function listTasks(root, { all } = {}) {
  const { tasks } = loadTasks(directory(root))
  return { tasks: all ? tasks : activeTasks(tasks) }
}

const fileList = text => splitList(text).map(file => path.posix.normalize(file.replaceAll('\\', '/')).replace(/^\.\//, ''))
const covers = (outer, inner) => outer === inner || inner.startsWith(outer.endsWith('/') ? outer : outer + '/')
function overlapping(tasks, id, agent, files) {
  return tasks.filter(t => t.id !== id && t.status === 'claimed' && !same(t.agent, agent)).map(t => ({ task: t.id, agent: t.agent,
    files: files.filter(mine => (t.files ?? []).some(theirs => covers(mine, theirs) || covers(theirs, mine))) }))
    .filter(overlap => overlap.files.length)
}

export function addTask(root, { depends, ...data }) {
  const allowed = ['agent', 'title', 'assignee', 'files', 'note']
  check(Object.keys(data).every(key => allowed.includes(key)), 'Unknown field')
  return withLock(directory(root, true), () => {
    const dir = directory(root)
    const known = new Set(loadTasks(dir).tasks.map(t => t.id))
    const needed = splitList(depends)
    for (const id of needed) check(known.has(id), 'Unknown task: ' + id)
    const id = randomUUID()
    writeRecord(dir, TASK, { version: 1, id, task: id, supersedes: [], depends: needed, time: new Date().toISOString(), status: 'open', ...data })
    return { task: id, status: 'open' }
  })
}
const outcome = { claim: 'claimed', done: 'done', release: 'open', cancel: 'cancelled' }
export function updateTask(root, { task: id, action, agent, takeOver = false, ...changes }) {
  check(Object.hasOwn(outcome, action), 'Use action claim, done, release or cancel')
  check(typeof agent === 'string' && agent.trim(), 'Missing or invalid agent')
  check(Object.keys(changes).every(key => ['files', 'note'].includes(key)), 'Unknown field')
  return withLock(directory(root, true), () => {
    const dir = directory(root)
    const { records, tasks } = loadTasks(dir)
    const task = tasks.find(t => t.id === id)
    check(task, 'Unknown task: ' + id)
    check(isActive(task), 'This task is already ' + task.status + '. Add a new one to continue the work.')
    const held = task.status === 'claimed' && !same(task.agent, agent)
    if (task.status === 'conflict') {
      check(['release', 'cancel'].includes(action), 'This task has a conflict: it changed on two devices. Release or cancel it first.')
    } else if (action !== 'cancel') {
      check(!held || takeOver, 'This task is claimed by ' + task.agent + '. Only the user should decide to use --take-over in the CLI.')
      check(action !== 'done' || task.status === 'claimed', 'Claim the task before finishing it')
    }
    if (action === 'claim') {
      check(!task.assignee || same(task.assignee, agent) || takeOver, 'This task is assigned to ' + task.assignee)
      check(!task.blocked_by, 'This task is waiting for: ' + task.blocked_by?.join(', '))
    }
    const tips = task.versions ?? [currentRecord(records, id)]
    const { assignee, files, note } = tips[0]
    const record = { version: 1, id: randomUUID(), task: id, supersedes: tips.map(r => r.id), depends: records.get(id).depends,
      time: new Date().toISOString(), status: outcome[action], agent, title: tips[0].title,
      ...Object.fromEntries(Object.entries({ assignee, files, note, ...changes }).filter(([, value]) => value !== undefined)) }
    writeRecord(dir, TASK, record)
    const overlaps = action === 'claim' ? overlapping(tasks, id, agent, fileList(record.files)) : []
    return { task: id, status: record.status,
      ...(overlaps.length ? { overlaps, warning: 'Another agent is changing some of these files. Agree on who goes first.' } : {}) }
  })
}
function currentRecord(records, task) {
  const used = new Set([...records.values()].flatMap(r => r.supersedes))
  return [...records.values()].find(r => r.task === task && !used.has(r.id))
}
