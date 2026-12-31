// Enough TOML to read, add and remove one table while every other line stays as
// it was. Whatever it does not understand is an error, never a guess, because a
// damaged file would keep the application from starting.
import { isDeepStrictEqual } from 'node:util'
import { check } from './store.mjs'

const escapes = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' }
const scalar = /(?:true|false|[+-]?(?:inf|nan)|\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d[\d:.Zz+-]*)?|\d\d:\d\d[\d:.]*|[+-]?\d[\w.+-]*)(?![\w.+-])/y

// Lists the headers and the key = value pairs with their place in the text.
function scan(text) {
  let i = 0
  const fail = () => { throw new Error('Unexpected TOML in line ' + text.slice(0, i).split('\n').length) }
  function take(pattern, group = 0) {
    pattern.lastIndex = i
    const found = pattern.exec(text)
    if (!found) return null
    i = pattern.lastIndex
    return found[group]
  }
  const space = () => take(/[ \t]*/y)
  const blank = () => take(/(?:[ \t\r\n]|#[^\n]*)*/y)
  const unescape = quoted => quoted?.replace(/\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8})|x([\da-fA-F]{2})|[ \t]*\r?\n\s*|([\s\S]))/g, (_, four, eight, two, one) => {
    const code = parseInt(four ?? eight ?? two, 16)
    if (code >= 0) return code <= 0x10ffff ? String.fromCodePoint(code) : fail()
    return one === undefined ? '' : escapes[one] ?? fail()
  })
  const line = () => take(/'([^'\n]*)'/y, 1) ?? unescape(take(/"((?:\\.|[^"\\\n])*)"/y, 1))
  const string = () => take(/'''(?:\r?\n)?([\s\S]*?)'''(?!')/y, 1) ?? unescape(take(/"""(?:\r?\n)?((?:\\[\s\S]|[^\\])*?)"""(?!")/y, 1)) ?? line()
  function key() {
    const parts = []
    do {
      space()
      parts.push(take(/[\w-]+/y) ?? line() ?? fail())
      space()
    } while (take(/\./y))
    return parts
  }
  // Reads items up to the closing character. Commas may be followed by nothing.
  function items(close, item) {
    for (blank(); !take(close); blank()) {
      item()
      blank()
      if (!take(/,/y)) return take(close) ?? fail()
    }
  }
  function pair() {
    const path = key()
    take(/=/y) ?? fail()
    space()
    return [path, value()]
  }
  // Numbers and dates are accepted, but nothing here needs what they say.
  function value() {
    const text = string()
    if (text !== undefined) return text
    if (take(/\[/y)) {
      const list = []
      items(/\]/y, () => list.push(value()))
      return list
    }
    if (take(/\{/y)) {
      const table = {}
      items(/\}/y, () => place(table, ...pair()))
      return table
    }
    return { true: true, false: false }[take(scalar) ?? fail()]
  }
  const entries = []
  let table = []
  for (blank(); i < text.length; blank()) {
    const start = text.lastIndexOf('\n', i) + 1
    const open = take(/\[\[?/y)
    if (open) {
      table = key()
      take(open === '[' ? /\]/y : /\]\]/y) ?? fail()
      entries.push({ kind: open === '[' ? 'table' : 'list', table, path: table, start })
    } else {
      const [own, value] = pair()
      entries.push({ kind: 'pair', table, path: [...table, ...own], own, value, start })
    }
    take(/[ \t]*(?:#[^\n]*)?(?:\n|\r\n|$)/y) ?? fail()
    entries.at(-1).end = i
  }
  return entries
}
function place(table, path, value) {
  for (const part of path.slice(0, -1)) {
    if (!Object.hasOwn(table, part)) table[part] = {}
    table = table[part]
  }
  table[path.at(-1)] = value
}
const within = (path, at) => at.every((part, i) => path[i] === part)
// A table may also be written inside its parent or with dotted keys. Adding a
// header for it then makes the file invalid, so those forms are left to the user.
function find(text, at) {
  const entries = scan(text)
  const outside = entries.some(e => e.kind !== 'table' && (within(at, e.path) || (within(e.path, at) && (e.kind === 'list' || !within(e.table, at)))))
  check(!outside, at[0] + ' is written in a form that is not edited automatically')
  const heads = entries.filter(e => e.kind === 'table' && isDeepStrictEqual(e.path, at))
  check(heads.length < 2, 'The table ' + at.join('.') + ' appears twice')
  return { entries, head: heads[0] }
}
export function readTable(text, at) {
  const { entries, head } = find(text, at)
  if (!head) return null
  const table = {}
  for (const { kind, path, value } of entries) if (kind === 'pair' && within(path, at)) place(table, path.slice(at.length), value)
  return table
}
// Takes ranges out from last to first, so the earlier ones keep their place.
const cut = (text, ranges) => ranges.sort((a, b) => b.start - a.start).reduce((left, { start, end }) => left.slice(0, start) + left.slice(end), text)
// From each header below a path to its last pair, and the blank lines after it.
function sections(text, entries, at) {
  return entries.filter(e => e.kind === 'table' && within(e.path, at)).map(head => {
    const next = entries.findIndex((e, i) => i > entries.indexOf(head) && e.kind !== 'pair')
    const { end } = entries.at(next < 0 ? -1 : next - 1)
    const gap = /(?:[ \t]*\r?\n)*/y
    gap.lastIndex = end
    gap.exec(text)
    return { start: head.start, end: gap.lastIndex }
  })
}
export function dropTable(text, at) {
  return cut(text, sections(text, find(text, at).entries, at))
}
// Sets the given keys of one table. A key with the value undefined is removed.
export function setTable(text, at, values) {
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const { entries, head } = find(text, at)
  const now = readTable(text, at)
  const keys = Object.keys(values)
  if (now && keys.every(key => isDeepStrictEqual(now[key], values[key]))) return text
  const body = keys.filter(key => values[key] !== undefined).map(key => key + ' = ' + render(values[key]) + newline).join('')
  const old = [...entries.filter(e => e.kind === 'pair' && isDeepStrictEqual(e.table, at) && keys.includes(e.own[0])),
    ...keys.flatMap(key => sections(text, entries, [...at, key]))]
  // The header comes before all of these, so its place does not change.
  const rest = cut(text, old)
  if (!head) return rest + (rest && !rest.endsWith('\n') ? newline : '') + (rest ? newline : '') + '[' + at.map(name).join('.') + ']' + newline + body
  const start = rest.slice(0, head.end)
  return start + (start.endsWith('\n') ? '' : newline) + body + rest.slice(head.end)
}
const name = part => /^[\w-]+$/.test(part) ? part : literal(part)
// A TOML literal string needs no escapes, which suits Windows paths.
// They cannot hold line breaks, which would let a folder name add settings.
const literal = text => /['\p{Cc}]/u.test(text) ? JSON.stringify(text).replaceAll('\x7f', '\\u007f') : `'${text}'`
const render = value => typeof value === 'string' ? literal(value) : Array.isArray(value) ? '[' + value.map(render).join(', ') + ']'
  : '{ ' + Object.entries(value).map(([key, item]) => name(key) + ' = ' + render(item)).join(', ') + ' }'
