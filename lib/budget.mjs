// Fits resume into an approximate token budget (four characters per token).
// Details go first, in this order. Decisions in force always stay readable.
import { check, clip } from './store.mjs'

const cut = (text, limit) => text && text.length > limit ? clip(text, limit) + '…' : text
const brief = ({ id, topic, decision }) => ({ id, topic, decision })
const steps = [
  ['details of proposals', s => { s.decisions.proposed = s.decisions.proposed.map(brief) }],
  ['details of revoked decisions', s => { s.decisions.revoked = s.decisions.revoked.map(({ id, topic }) => ({ id, topic })) }],
  ['notes and files of tasks', s => { for (const task of s.tasks) { delete task.note; delete task.files } }],
  ['details of inherited decisions', s => { for (const scope of s.inherited) scope.in_force = scope.in_force.map(brief) }],
  ['long optional fields of handoffs', s => {
    for (const tip of s.tips) for (const key of ['decisions', 'evidence', 'artifacts']) if (tip[key]) tip[key] = cut(tip[key], 300)
  }],
  ['source and reason of decisions in force', s => { s.decisions.in_force = s.decisions.in_force.map(brief) }],
  ['long main fields of handoffs', s => {
    for (const tip of s.tips) for (const key of ['goal', 'done', 'next', 'blockers']) if (tip[key]) tip[key] = cut(tip[key], 600)
  }],
  ['text of proposals', s => { s.decisions.proposed = s.decisions.proposed.map(({ id, topic }) => ({ id, topic })) }]
]
// indent is the one the caller prints with, because spaces cost tokens too.
export function fit(state, budget, indent) {
  const size = value => JSON.stringify(value, null, indent).length / 4
  if (budget === undefined) return state
  check(/^\d{3,7}$/.test(budget), 'Use a budget between 100 and 9999999 tokens')
  if (size(state) <= +budget) return state
  const result = { ...structuredClone(state), trimmed: [], over_budget: true }
  for (const [name, shorten] of steps) {
    const before = size(result)
    shorten(result)
    if (size(result) < before) result.trimmed.push(name)
    if (size(result) <= +budget) {
      delete result.over_budget
      return result
    }
  }
  return result
}
