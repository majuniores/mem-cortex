// Imports conversations from the export files of ChatGPT and Claude. They stay
// searchable in the project they were chosen for and never enter resume.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { directory } from './project.mjs'
import { redact } from './secrets.mjs'
import { check, clip, fold, folder, read, splitList, stat, withLock, writeAtomic } from './store.mjs'

const EXPORT_LIMIT = 500 * 1024 * 1024
const SESSION_LIMIT = 4 * 1024 * 1024
const MESSAGE_LIMIT = 200000
const TITLE_LIMIT = 500
const instant = value => {
  const date = new Date(typeof value === 'number' ? value * 1000 : value ?? NaN)
  return isNaN(date) ? undefined : date.toISOString()
}
const textOf = parts => (Array.isArray(parts) ? parts : []).filter(part => typeof part === 'string').join('\n').trim()

function fromChatGpt(chat) {
  // Edited messages leave branches behind. Follow the one the user kept.
  const nodes = []
  const seen = new Set()
  for (let id = Object.hasOwn(chat.mapping, chat.current_node ?? '') ? chat.current_node : latestLeaf(chat.mapping); id && chat.mapping[id] && !seen.has(id); id = chat.mapping[id].parent) {
    seen.add(id)
    nodes.unshift(chat.mapping[id])
  }
  return { source: 'chatgpt', key: chat.conversation_id ?? chat.id ?? chat.uuid, title: chat.title, started: instant(chat.create_time),
    updated: instant(chat.update_time ?? chat.create_time),
    messages: nodes.map(node => node?.message).filter(m => ['user', 'assistant'].includes(m?.author?.role))
      .map(m => ({ role: m.author.role, time: instant(m.create_time), text: textOf(m.content?.parts) })) }
}
// Without a current message, the branch written last is the one that was kept.
function latestLeaf(mapping) {
  const parents = new Set(Object.values(mapping).map(node => node?.parent))
  const at = id => mapping[id]?.message?.create_time ?? 0
  return Object.keys(mapping).filter(id => !parents.has(id)).reduce((best, id) => best === undefined || at(id) >= at(best) ? id : best, undefined)
}
function fromClaude(chat) {
  return { source: 'claude', key: chat.uuid, title: chat.name, started: instant(chat.created_at), updated: instant(chat.updated_at ?? chat.created_at),
    messages: chat.chat_messages.filter(Boolean).map(m => ({ role: m.sender === 'human' ? 'user' : 'assistant', time: instant(m.created_at),
      text: (typeof m.content === 'string' ? m.content.trim() : textOf((Array.isArray(m.content) ? m.content : []).map(part => part?.type === 'text' ? part.text : null))) || (typeof m.text === 'string' ? m.text.trim() : '') })) }
}
function parse(file) {
  let data
  try { data = JSON.parse(read(file, EXPORT_LIMIT)) } catch (error) {
    throw error instanceof SyntaxError ? new Error('Not a ChatGPT or Claude export. Extract the ZIP and choose conversations.json.') : error
  }
  const chats = (Array.isArray(data) ? data : []).map(chat =>
    chat?.mapping && typeof chat.mapping === 'object' ? fromChatGpt(chat) : Array.isArray(chat?.chat_messages) ? fromClaude(chat) : null)
  check(chats.length && chats.some(Boolean), 'Not a ChatGPT or Claude export. Extract the ZIP and choose conversations.json.')
  const readable = chats.filter(chat => typeof chat?.key === 'string').map(chat => ({ ...chat, title: clip(String(chat.title || 'Untitled'), TITLE_LIMIT),
    id: chat.source + '-' + createHash('sha256').update(chat.key).digest('hex').slice(0, 24) }))
  return { chats: readable, unreadable: chats.length - readable.length }
}
const wordsOf = query => fold(query).trim().split(/\s+/)
const contains = (session, terms) => {
  const text = fold([session.title, ...session.messages.map(m => m.text)].join('\n'))
  return terms.every(term => text.includes(term))
}
// Which of two exports of the same moment holds more of the conversation.
const weight = ({ messages }) => [messages.length, messages.reduce((sum, m) => sum + redact(m.text).length, 0)]
function shorter(a, b) {
  const [[x, i], [y, j]] = [weight(a), weight(b)]
  return x < y || (x === y && i < j)
}
export function importChats(root, source, { match, ids, all, preview }) {
  check([match?.trim(), ids?.trim(), all].filter(Boolean).length === 1,
    'Choose the conversations of this project with --match "words" or --ids ID,ID, or add --all to import every one. Words also match inside other words, so check with --preview first.')
  const { chats, unreadable } = parse(path.resolve(source))
  const wanted = splitList(ids)
  for (const id of wanted) check(chats.some(chat => chat.id === id), 'That conversation is not in this file: ' + id)
  const chosen = chats.filter(chat => all || (ids ? wanted.includes(chat.id) : contains(chat, wordsOf(match))))
  if (preview) return { matched: chosen.length, skipped: chats.length - chosen.length, unreadable,
    conversations: chosen.map(({ id, title, updated, messages }) => ({ id, title: redact(title), updated, messages: messages.length })) }
  return withLock(directory(root, true), () => {
    const dir = folder(path.join(directory(root), 'sessions'), true)
    const result = { matched: chosen.length, skipped: chats.length - chosen.length, added: 0, updated: 0, redacted: 0, truncated: 0, unreadable }
    for (const { key, id, title, messages, ...rest } of chosen) {
      const session = { version: 1, id, ...rest, title: redact(title), messages: messages.filter(m => m.text)
        .map(m => ({ ...m, text: redact(m.text) })) }
      for (const m of session.messages) if (m.text.length > MESSAGE_LIMIT) {
        m.text = clip(m.text, MESSAGE_LIMIT) + '…'
        session.truncated = true
      }
      if (messages.some(m => m.text && redact(m.text) !== m.text)) result.redacted++
      // Keep the end of a very long conversation, where its conclusions are.
      while (Buffer.byteLength(JSON.stringify(session)) > SESSION_LIMIT && session.messages.length) {
        session.messages.splice(0, Math.ceil(session.messages.length / 10))
        session.truncated = true
      }
      if (session.truncated) result.truncated++
      const file = path.join(dir, id + '.json')
      const text = JSON.stringify(session, null, 1) + '\n'
      const known = stat(file) && read(file, SESSION_LIMIT * 2)
      // An older export must not erase what a newer one brought.
      let stored = null
      try { stored = known && JSON.parse(known) } catch {} // A damaged file is replaced.
      if (known === text) continue
      if (stored?.updated && (!session.updated || stored.updated > session.updated)) continue
      if (stored?.updated === session.updated && Array.isArray(stored?.messages) && shorter(session, stored)) continue
      writeAtomic(file, text)
      result[known ? 'updated' : 'added']++
    }
    return result
  })
}
export const hasSessions = dir => Boolean(stat(path.join(dir, 'sessions'))) && fs.readdirSync(path.join(dir, 'sessions')).some(name => name.endsWith('.json'))
export function loadSessions(dir) {
  const from = dir && folder(path.join(dir, 'sessions'))
  return (from ? fs.readdirSync(from) : []).filter(name => name.endsWith('.json')).map(name => {
    let session
    try { session = JSON.parse(read(path.join(from, name), SESSION_LIMIT * 2)) } catch { throw new Error('Unreadable conversation: ' + name) }
    check(session?.version === 1 && name === session.id + '.json' && typeof session.title === 'string' && Array.isArray(session.messages) &&
      session.messages.every(m => typeof m?.text === 'string'), 'Unreadable conversation: ' + name)
    return session
  }).sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''))
}
export function searchSessions(sessions, query) {
  const terms = wordsOf(query)
  return sessions.filter(session => contains(session, terms)).map(session => ({
    id: session.id, source: session.source, title: session.title, started: session.started, updated: session.updated,
    excerpts: excerpts(session, terms) }))
}
export const pieces = (text, length) => text.match(new RegExp(`[\\s\\S]{1,${length}}(?=\\s|$)|[\\s\\S]{1,${length}}`, 'gu')) ?? []
function excerpts(session, terms) {
  return session.messages.flatMap(({ role, time, text }) => pieces(text, 280).map(part => ({ role, time, text: part.trim(),
    score: terms.filter(term => fold(part).includes(term)).length })))
    .filter(part => part.score).sort((a, b) => b.score - a.score).slice(0, 3).map(({ score, ...part }) => part)
}
