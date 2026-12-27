/**
 * TEST CODE. Preloaded after loopbackOnly.mjs by rulesVerifyCli.test.ts, so the
 * real googleapis client can be run to the end without leaving this process.
 *
 * Every https.request is written to HTTPS_LOG and answered by an HTTP server on
 * 127.0.0.1 in this same process: the token exchange, and the two Rules API
 * reads from RULES_STUB, a JSON object of path → body. Anything else is a 404.
 */
import { appendFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'

const bodies = JSON.parse(process.env.RULES_STUB)
const server = http.createServer((req, res) => {
  const body = req.headers['x-real-host'] === 'oauth2.googleapis.com'
    ? { access_token: 'CANARY-ACCESS-TOKEN', expires_in: 3600, token_type: 'Bearer' }
    : bodies[req.url]
  res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}))
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
server.unref()

https.request = (url, options, callback) => {
  const { host, pathname } = new URL(url)
  appendFileSync(process.env.HTTPS_LOG, `${options.method} ${host}${pathname}\n`)
  return http.request({
    host: '127.0.0.1', port: server.address().port, path: pathname, method: options.method,
    headers: { 'content-type': 'application/json', 'x-real-host': host },
  }, callback)
}
syncBuiltinESMExports()
