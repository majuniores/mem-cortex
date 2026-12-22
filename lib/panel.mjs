// A page for the user, served to this computer only. The address carries a
// random token that the page removes from it, so no history or referrer has it.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { doctor } from './doctor.mjs'
import { activity, approve, decisions, listTasks, load, revoke, rivalsOf, search } from './memory.mjs'
import { check } from './store.mjs'

const page = fs.readFileSync(new URL('./panel.html', import.meta.url), 'utf8')
const BODY_LIMIT = 65536
const AGENT = 'user in panel'

async function body(req) {
  req.setEncoding('utf8')
  let text = ''
  for await (const part of req) {
    text += part
    check(text.length <= BODY_LIMIT, 'Request too large')
  }
  const data = JSON.parse(text)
  check(data && typeof data === 'object', 'Invalid request')
  return data
}
export async function openPanel(root, { port = '4317' } = {}) {
  check(/^\d{1,5}$/.test(port) && +port < 65536, 'Use a port number')
  const token = randomBytes(24).toString('base64url')
  const routes = {
    'GET /api/state': () => {
      const { state } = load(root)
      return { name: path.basename(root), state, rivals: rivalsOf(state.decisions), ledger: decisions(root).decisions,
        tasks: listTasks(root, { all: true }).tasks, activity: activity(root, { since: '365d' }), problems: doctor(root).problems }
    },
    'GET /api/search': url => search(root, url.searchParams.get('q') ?? ''),
    'POST /api/approve': async (_, req) => {
      const { id, source, replaces } = await body(req)
      return approve(root, id, { agent: AGENT, source, replaces })
    },
    'POST /api/revoke': async (_, req) => {
      const { id, source } = await body(req)
      return revoke(root, id, { agent: AGENT, source })
    }
  }
  const server = http.createServer(async (req, res) => {
    const nonce = randomBytes(16).toString('base64')
    const send = (status, content, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin',
        'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` })
      res.end(typeof content === 'string' ? content : JSON.stringify(content))
    }
    // Another site can reach a local port, so the names must be local too.
    const own = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`]
    const { host, origin } = req.headers
    if (!own.includes(host) || (origin && !own.includes(origin.replace(/^http:\/\//, '')))) return send(403, { error: 'Forbidden' })
    if (!URL.canParse(req.url, 'http://' + host)) return send(400, { error: 'Invalid address' })
    const url = new URL(req.url, 'http://' + host)
    if (req.method === 'GET' && req.url === '/') return send(200, page.replaceAll('NONCE', nonce), 'text/html')
    const route = routes[req.method + ' ' + url.pathname]
    if (!route) return send(404, { error: 'Not found' })
    const given = Buffer.from(String(req.headers['x-mem-cortex-token'] ?? '')), wanted = Buffer.from(token)
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return send(403, { error: 'Open the panel with the address printed in the terminal' })
    try { send(200, await route(url, req)) } catch (error) { send(400, { error: error.message }) }
  })
  await new Promise((ready, fail) => {
    server.once('error', error => fail(new Error(error.code === 'EADDRINUSE' ? 'Port ' + port + ' is in use. Choose another with --port.' : error.message)))
    server.listen(+port, '127.0.0.1', ready)
  })
  return { url: `http://127.0.0.1:${server.address().port}/#token=${token}`, stop: 'Press Ctrl+C to close the panel' }
}
